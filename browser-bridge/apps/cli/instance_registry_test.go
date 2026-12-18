package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"
)

func TestNativeHostInstancesDoNotStealSockets(t *testing.T) {
	root := t.TempDir()
	if runtime.GOOS != "windows" {
		var err error
		root, err = os.MkdirTemp("/tmp", "abb-i-")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { os.RemoveAll(root) })
	}
	t.Setenv("ABB_SUPPORT_DIR", root)
	t.Setenv("ABB_SOCKET", "")
	first, err := newNativeHostSocketPath()
	if err != nil {
		t.Fatal(err)
	}
	second, err := newNativeHostSocketPath()
	if err != nil {
		t.Fatal(err)
	}
	if first == second {
		t.Fatal("host sockets must be unique")
	}
	for _, socket := range []string{first, second} {
		listener, err := listenBridge(socket)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { listener.Close() })
		go func() {
			for {
				conn, err := listener.Accept()
				if err != nil {
					return
				}
				conn.Close()
			}
		}()
		if err := probeSocket(socket); err != nil {
			t.Fatal(err)
		}
		if err := publishNativeHostInstance(socket, "12345678-1234-1234-1234-123456789abc", "0.2.2", "0.2.0"); err != nil {
			t.Fatal(err)
		}
	}
	instances := activeNativeHostInstances()
	if len(instances) != 2 {
		t.Fatalf("expected two instances, got %d", len(instances))
	}
	if got := defaultSocketPath(); got != "" {
		t.Fatalf("ambiguous instance must not select a socket: %q", got)
	}
	if _, err := sendCLIRequest("", "agent_browser_bridge.ping", nil); err == nil {
		t.Fatal("ambiguous CLI request must fail")
	}
	if err := os.WriteFile(filepath.Join(root, "instances", "bad.json"), []byte(`{"socketPath":"/tmp/unowned.sock"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if got := len(activeNativeHostInstances()); got != 2 {
		t.Fatalf("malformed record admitted: %d", got)
	}
	var output bytes.Buffer
	if err := handleNativeInstances([]string{"--json", "--request-selection"}, &output); err != nil {
		t.Fatal(err)
	}
	if err := publishInstanceSelection(second, "12345678-1234-1234-1234-123456789abc"); err != nil {
		t.Fatal(err)
	}
	output.Reset()
	if err := handleNativeInstances([]string{"--json"}, &output); err != nil {
		t.Fatal(err)
	}
	var records []struct{ HostID, SelectionHash string }
	if err := json.Unmarshal(output.Bytes(), &records); err != nil || len(records) != 2 {
		t.Fatalf("expected two verified records: %v %s", err, output.String())
	}
	for _, record := range records {
		if (record.HostID == nativeHostID(second)) != (len(record.SelectionHash) == 64) {
			t.Fatalf("wrong selection: %+v", record)
		}
	}
}

func TestWindowsRejectsUnverifiableNativeHostInstance(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("Windows ownership check")
	}
	t.Setenv("ABB_SUPPORT_DIR", t.TempDir())
	socket, err := newNativeHostSocketPath()
	if err != nil {
		t.Fatal(err)
	}
	if err := publishNativeHostInstance(socket, "12345678-1234-1234-1234-123456789abc", "0.2.2", "0.2.0"); err != nil {
		t.Fatal(err)
	}
	if len(activeNativeHostInstances()) != 0 {
		t.Fatal("unverified Windows instance must not be trusted")
	}
	var record nativeHostInstance
	path := nativeHostInstanceFile(socket)
	if !readInstanceRecord(path, 0, &record) {
		t.Fatal("private record not readable")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if readInstanceRecord(path, 0, &record) {
		t.Fatal("inherited directory access must not be treated as an owner-only record")
	}
}

func TestRecordRetryIsBoundedAndWindowsOnly(t *testing.T) {
	for _, tc := range []struct {
		err   error
		retry bool
	}{
		{os.ErrPermission, false},
		{&os.PathError{Op: "open", Err: syscall.Errno(5)}, false},
		{&os.PathError{Op: "open", Err: syscall.Errno(32)}, true},
		{&os.LinkError{Op: "rename", Err: syscall.Errno(5)}, true},
	} {
		err := tc.err
		attempts := 0
		got := retryRecordIO(func() error {
			attempts++
			return err
		})
		want := 1
		if runtime.GOOS == "windows" && tc.retry {
			want = 6
		}
		if got != err || attempts != want {
			t.Fatalf("got %v after %d attempts, want %v after %d", got, attempts, err, want)
		}
	}
}
