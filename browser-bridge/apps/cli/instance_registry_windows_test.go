//go:build windows

package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestInstanceRecordWaitsForWindowsHandles(t *testing.T) {
	path := filepath.Join(t.TempDir(), "record.json")
	if err := writeInstanceRecord(path, "old"); err != nil {
		t.Fatal(err)
	}
	reader, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	time.AfterFunc(35*time.Millisecond, func() { reader.Close() })
	if err := writeInstanceRecord(path, "new"); err != nil {
		t.Fatalf("replace while reader closing: %v", err)
	}

	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := windows.CreateFile(name, windows.GENERIC_READ, 0, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	locked := os.NewFile(uintptr(handle), path)
	defer locked.Close()
	time.AfterFunc(35*time.Millisecond, func() { locked.Close() })
	var got string
	if !readInstanceRecord(path, 0, &got) || got != "new" {
		t.Fatalf("read while exclusive handle closing: %q", got)
	}
}
