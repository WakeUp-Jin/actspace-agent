package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"syscall"
	"time"
)

var extensionInstanceIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

type nativeHostInstance struct {
	HostID           string `json:"hostId"`
	ExtensionID      string `json:"extensionInstanceId"`
	SocketPath       string `json:"socketPath"`
	HostVersion      string `json:"hostVersion"`
	ExtensionVersion string `json:"extensionVersion"`
	ProtocolVersion  string `json:"protocolVersion"`
	StartedAt        string `json:"startedAt"`
}

// Process identity stays in the private registry, outside the CLI response.
type nativeHostRecord struct {
	nativeHostInstance
	PID          int   `json:"pid,omitempty"`
	ProcessStart int64 `json:"processStart,omitempty,string"`
}

func newNativeHostSocketPath() (string, error) {
	bytes := make([]byte, 8)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return nativeHostSocket("s-" + hex.EncodeToString(bytes) + ".sock"), nil
}

func nativeHostInstanceFile(socketPath string) string {
	return filepath.Join(defaultSupportDir(), "instances", nativeHostID(socketPath)+".json")
}

func publishNativeHostInstance(socketPath string, extensionID string, extensionVersion string, protocolVersion string) error {
	if !extensionInstanceIDPattern.MatchString(extensionID) {
		return fmt.Errorf("invalid extension instance ID")
	}
	if protocolVersion != "0.2.0" {
		return fmt.Errorf("unsupported extension protocol version")
	}
	path := nativeHostInstanceFile(socketPath)
	record := nativeHostInstance{
		HostID: nativeHostID(socketPath), ExtensionID: extensionID, SocketPath: socketPath,
		HostVersion: version, ExtensionVersion: extensionVersion, ProtocolVersion: protocolVersion,
		StartedAt: time.Now().UTC().Format(time.RFC3339),
	}
	pid := os.Getpid()
	start, _ := hostProcessState(pid)
	return writeInstanceRecord(path, nativeHostRecord{nativeHostInstance: record, PID: pid, ProcessStart: start})
}

func writeInstanceRecord(path string, record any) error {
	payload, err := json.Marshal(record)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	temp, err := createPrivateRecord(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	if _, err := temp.Write(payload); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return retryRecordIO(func() error { return os.Rename(temp.Name(), path) })
}

// Bound the wait to 155 ms per record. Replacing a destination still open
// without delete sharing can also surface as access denied on Windows.
func retryRecordIO(operation func() error) error {
	const sharingViolation = syscall.Errno(32)
	const accessDenied = syscall.Errno(5)
	err := operation()
	for attempt := 0; runtime.GOOS == "windows" && err != nil && attempt < 5; attempt++ {
		link, rename := err.(*os.LinkError)
		if !errors.Is(err, sharingViolation) && !(rename && link.Op == "rename" && errors.Is(err, accessDenied)) {
			break
		}
		time.Sleep(5 * time.Millisecond << attempt)
		err = operation()
	}
	return err
}

func readInstanceRecord(path string, maxAge time.Duration, target any) bool {
	var info os.FileInfo
	var file *os.File
	err := retryRecordIO(func() error {
		var err error
		info, err = os.Lstat(path)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return os.ErrInvalid
		}
		file, err = os.Open(path)
		return err
	})
	if err != nil {
		return false
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) || !isPrivateRecord(file, opened) {
		return false
	}
	if maxAge > 0 && time.Since(opened.ModTime()) > maxAge {
		return false
	}
	payload, err := io.ReadAll(io.LimitReader(file, 4097))
	return err == nil && len(payload) <= 4096 && json.Unmarshal(payload, target) == nil
}

var hostRecordName = regexp.MustCompile(`^s-[a-f0-9]{16}\.sock\.json$`)

func removeExitedHostRecord(path string, record nativeHostRecord) {
	// Legacy records, invalid PIDs and inconclusive process queries are not evidence of exit.
	if record.PID <= 0 || record.PID > 1<<31-1 {
		return
	}
	start, gone := hostProcessState(record.PID)
	reused := start > 0 && record.ProcessStart > 0 && start != record.ProcessStart
	if !gone && !reused {
		return
	}
	// A host may have republished while the probe was in flight.
	var current nativeHostRecord
	if readInstanceRecord(path, 0, &current) && current == record {
		_ = os.Remove(path)
	}
}

// Work is proportional to the number of registry entries, with one bounded probe per host.
func activeNativeHostInstances() []nativeHostInstance {
	dir := filepath.Join(defaultSupportDir(), "instances")
	files, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	instances := make([]nativeHostInstance, 0, len(files))
	for _, file := range files {
		if file.IsDir() || !hostRecordName.MatchString(file.Name()) {
			continue
		}
		path := filepath.Join(dir, file.Name())
		var instance nativeHostRecord
		if !readInstanceRecord(path, 0, &instance) ||
			!extensionInstanceIDPattern.MatchString(instance.ExtensionID) ||
			file.Name() != instance.HostID+".json" ||
			instance.SocketPath != nativeHostSocket(instance.HostID) ||
			instance.ProtocolVersion != "0.2.0" {
			continue
		}
		if !privateInstanceEndpoint(instance.SocketPath) {
			if _, err := os.Lstat(instance.SocketPath); os.IsNotExist(err) {
				removeExitedHostRecord(path, instance)
			}
			continue
		}
		conn, err := dialBridge(instance.SocketPath, 100*time.Millisecond)
		if err != nil {
			removeExitedHostRecord(path, instance)
			continue
		}
		conn.Close()
		instances = append(instances, instance.nativeHostInstance)
	}
	sort.Slice(instances, func(i, j int) bool { return instances[i].HostID < instances[j].HostID })
	return instances
}

func selectionFile(socketPath string) string {
	return filepath.Join(defaultSupportDir(), "instances", "selection-"+nativeHostID(socketPath)+".json")
}

type instanceSelection struct {
	Nonce      string `json:"nonce"`
	InstanceID string `json:"instanceId"`
	HostID     string `json:"hostId"`
	SelectedAt string `json:"selectedAt"`
}

func publishInstanceSelection(socketPath string, extensionID string) error {
	if !extensionInstanceIDPattern.MatchString(extensionID) {
		return fmt.Errorf("invalid extension instance ID")
	}
	challengePath := filepath.Join(defaultSupportDir(), "instances", "selection-challenge.json")
	var challenge struct {
		Nonce string `json:"nonce"`
	}
	if !readInstanceRecord(challengePath, 5*time.Minute, &challenge) || len(challenge.Nonce) < 24 {
		return fmt.Errorf("no active selection challenge")
	}
	return writeInstanceRecord(selectionFile(socketPath), instanceSelection{
		Nonce: challenge.Nonce, InstanceID: extensionID, HostID: nativeHostID(socketPath),
		SelectedAt: time.Now().UTC().Format(time.RFC3339Nano),
	})
}

// Internal companion to the desktop connection picker. Windows cannot use POSIX
// mode and uid checks in Node, so the helper validates the opened records and pipes.
func handleNativeInstances(args []string, stdout io.Writer) error {
	if len(args) == 2 && args[0] == "--json" && args[1] == "--request-selection" {
		challenge := map[string]string{"nonce": rand.Text()}
		path := filepath.Join(defaultSupportDir(), "instances", "selection-challenge.json")
		if err := writeInstanceRecord(path, challenge); err != nil {
			return err
		}
		return writeJSON(stdout, challenge)
	}
	if len(args) != 1 || args[0] != "--json" {
		return fmt.Errorf("usage: abb native-instances --json [--request-selection]")
	}
	type candidate struct {
		nativeHostInstance
		SelectionHash string `json:"selectionHash,omitempty"`
	}
	records := []candidate{}
	for _, instance := range activeNativeHostInstances() {
		entry := candidate{nativeHostInstance: instance}
		var click instanceSelection
		if readInstanceRecord(selectionFile(instance.SocketPath), 5*time.Minute, &click) &&
			click.InstanceID == instance.ExtensionID && click.HostID == instance.HostID {
			entry.SelectionHash = fmt.Sprintf("%x", sha256.Sum256([]byte(click.Nonce)))
		}
		records = append(records, entry)
	}
	return writeJSON(stdout, records)
}
