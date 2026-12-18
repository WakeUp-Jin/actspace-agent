//go:build windows

package main

import (
	"crypto/rand"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unsafe"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

const bridgePipePrefix = "\\\\.\\pipe\\actspace-abb-"

func nativeHostSocket(name string) string { return bridgePipePrefix + name }

func nativeHostID(endpoint string) string {
	return filepath.Base(strings.TrimPrefix(endpoint, bridgePipePrefix))
}

func localPipe(path string) bool {
	id, ok := strings.CutPrefix(path, bridgePipePrefix)
	return ok && id != "" && !strings.ContainsAny(id, "/\\:")
}

// dialBridge verifies the owner and access list on the connected pipe itself.
func privateInstanceEndpoint(path string) bool { return localPipe(path) }

func privateDescriptor() (string, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", err
	}
	sid := user.User.Sid.String()
	return "O:" + sid + "D:P(A;;FA;;;" + sid + ")", nil
}

// Check the opened object, not a path inspected before connecting or reading.
// Only the current user's SID may own and access an instance or its pipe.
func checkPrivateHandle(handle windows.Handle, kind windows.SE_OBJECT_TYPE) error {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	sd, err := windows.GetSecurityInfo(handle, kind, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	owner, _, err := sd.Owner()
	if err != nil || owner == nil || !owner.Equals(user.User.Sid) {
		return errors.New("browser bridge owner mismatch")
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil || acl.AceCount != 1 {
		return errors.New("browser bridge access is not private")
	}
	var ace *windows.ACCESS_ALLOWED_ACE
	if err := windows.GetAce(acl, 0, &ace); err != nil {
		return err
	}
	// SidStart is the first DWORD of the variable-length SID embedded in ACCESS_ALLOWED_ACE.
	if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || !(*windows.SID)(unsafe.Pointer(&ace.SidStart)).Equals(user.User.Sid) {
		return errors.New("browser bridge access is not restricted to this user")
	}
	return nil
}

func createPrivateRecord(dir string) (*os.File, error) {
	sddl, err := privateDescriptor()
	if err != nil {
		return nil, err
	}
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return nil, err
	}
	path := filepath.Join(dir, ".record-"+rand.Text())
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	attr := windows.SecurityAttributes{SecurityDescriptor: sd}
	attr.Length = uint32(unsafe.Sizeof(attr))
	handle, err := windows.CreateFile(p, windows.GENERIC_WRITE, 0, &attr, windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(handle), path), nil
}

func isPrivateRecord(file *os.File, _ os.FileInfo) bool {
	return checkPrivateHandle(windows.Handle(file.Fd()), windows.SE_FILE_OBJECT) == nil
}

func listenBridge(path string) (net.Listener, error) {
	if !localPipe(path) {
		return nil, errors.New("expected a local ActSpace browser pipe")
	}
	sddl, err := privateDescriptor()
	if err != nil {
		return nil, err
	}
	// go-winio rejects remote clients. The pipe disappears on the final close.
	return winio.ListenPipe(path, &winio.PipeConfig{SecurityDescriptor: sddl})
}

func dialBridge(path string, timeout time.Duration) (net.Conn, error) {
	if !localPipe(path) {
		return nil, errors.New("expected a local ActSpace browser pipe")
	}
	conn, err := winio.DialPipe(path, &timeout)
	if err != nil {
		return nil, err
	}
	handle, ok := conn.(interface{ Fd() uintptr })
	if !ok {
		conn.Close()
		return nil, errors.New("cannot verify browser bridge pipe")
	}
	if err := checkPrivateHandle(windows.Handle(handle.Fd()), windows.SE_KERNEL_OBJECT); err != nil {
		conn.Close()
		return nil, fmt.Errorf("check pipe: %w", err)
	}
	return conn, nil
}

func hostProcessState(pid int) (start int64, gone bool) {
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return 0, errors.Is(err, windows.ERROR_INVALID_PARAMETER)
	}
	defer windows.CloseHandle(handle)
	// An exited process can still have a PID while another handle remains open.
	if result, err := windows.WaitForSingleObject(handle, 0); err == nil && result == windows.WAIT_OBJECT_0 {
		return 0, true
	}
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(handle, &created, &exited, &kernel, &user); err != nil {
		return 0, false
	}
	return created.Nanoseconds(), false
}
