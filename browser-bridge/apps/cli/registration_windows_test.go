//go:build windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// Do not touch the machine's Chrome registration, even on a real Windows test runner.
type testChromeKey struct {
	value  string
	err    error
	writes int
}

func (k *testChromeKey) current() (string, error) { return k.value, nil }
func (k *testChromeKey) install(path string) error {
	k.writes++
	if k.err != nil {
		return k.err
	}
	k.value = path
	return nil
}

func TestWindowsChromeRegistration(t *testing.T) {
	root := t.TempDir()
	t.Setenv("LOCALAPPDATA", root)
	t.Setenv("ABB_SUPPORT_DIR", "")
	t.Setenv("ABB_CHROME_MANIFEST_PATH", "")
	if standaloneManifest() {
		t.Fatal("default path must use Chrome registration")
	}
	path := defaultChromeManifestPath()
	if path != filepath.Join(root, "AgentBrowserBridge", "NativeMessagingHosts", nativeHostName+".json") {
		t.Fatal(path)
	}
	binary := filepath.Join(root, "中文 组件.exe")
	if err := os.WriteFile(binary, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	origin := extensionOrigin(defaultExtensionID)
	reg := &testChromeKey{value: filepath.Join(root, "existing.json")}
	if _, err := registerChromeHost(reg, path, binary, origin); err == nil || reg.writes != 0 {
		t.Fatal("foreign registration was replaced")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("wrote manifest on conflict")
	}
	reg.value = ""
	if _, err := registerChromeHost(reg, path, binary, "chrome-extension://invalid/"); err == nil || reg.writes != 0 {
		t.Fatal("unexpected extension was registered")
	}
	reg.err = errors.New("access denied")
	if report, err := registerChromeHost(reg, path, binary, origin); !errors.Is(err, reg.err) || report.Installed {
		t.Fatal("registration error should reach the caller")
	}
	reg.err = nil
	for range 2 {
		if report, err := registerChromeHost(reg, path, binary, origin); err != nil || !report.Installed {
			t.Fatalf("register: %+v %v", report, err)
		}
	}
	if reg.value != path || reg.writes != 2 {
		t.Fatalf("registration should be idempotent: %+v", reg)
	}
	manifest, err := readNativeHostManifest(path)
	if err != nil || manifest.Path != binary || manifest.Type != "stdio" || len(manifest.AllowedOrigins) != 1 || manifest.AllowedOrigins[0] != origin {
		t.Fatalf("invalid manifest: %+v %v", manifest, err)
	}
	const external = `{"name":"external"}`
	if err := os.WriteFile(path, []byte(external), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := registerChromeHost(reg, path, binary, origin); err == nil || reg.writes != 2 {
		t.Fatal("replaced another manifest")
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != external {
		t.Fatal("changed existing manifest")
	}
	for _, name := range []string{"ABB_SUPPORT_DIR", "ABB_CHROME_MANIFEST_PATH"} {
		t.Setenv(name, root)
		if !standaloneManifest() {
			t.Fatalf("%s must not register the user host", name)
		}
		t.Setenv(name, "")
	}
}
