//go:build !windows

package main

import (
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

func ownedByCurrentUser(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == uint32(os.Getuid())
}

func nativeHostSocket(name string) string { return filepath.Join(defaultSupportDir(), name) }
func nativeHostID(endpoint string) string { return filepath.Base(endpoint) }

func createPrivateRecord(dir string) (*os.File, error) { return os.CreateTemp(dir, ".record-*") }

func isPrivateRecord(_ *os.File, info os.FileInfo) bool {
	return info.Mode().Perm()&0077 == 0 && ownedByCurrentUser(info)
}

func listenBridge(path string) (net.Listener, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0600); err != nil {
		listener.Close()
		return nil, err
	}
	return listener, nil
}

func dialBridge(path string, timeout time.Duration) (net.Conn, error) {
	return net.DialTimeout("unix", path, timeout)
}

func privateInstanceEndpoint(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode()&os.ModeSocket != 0 && info.Mode().Perm()&0077 == 0 && ownedByCurrentUser(info)
}

func hostProcessState(pid int) (start int64, gone bool) {
	if err := syscall.Kill(pid, 0); err != nil {
		return 0, err == syscall.ESRCH
	}
	return hostProcessStart(pid), false
}
