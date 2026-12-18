//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const chromeKey = `Software\Google\Chrome\NativeMessagingHosts\` + nativeHostName

type chromeRegistration interface {
	current() (string, error)
	install(string) error
}

// Chrome checks the 32-bit view first. Only the current user's registration may be installed.
type userRegistration struct{}

func (userRegistration) current() (string, error) {
	for _, view := range []uint32{registry.WOW64_32KEY, registry.WOW64_64KEY} {
		key, err := registry.OpenKey(registry.CURRENT_USER, chromeKey, registry.QUERY_VALUE|view)
		if errors.Is(err, registry.ErrNotExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		path, _, err := key.GetStringValue("")
		key.Close()
		if errors.Is(err, registry.ErrNotExist) {
			continue
		}
		return path, err
	}
	return "", nil
}

func (userRegistration) install(path string) error {
	key, _, err := registry.CreateKey(registry.CURRENT_USER, chromeKey, registry.QUERY_VALUE|registry.SET_VALUE|registry.WOW64_32KEY)
	if err != nil {
		return err
	}
	defer key.Close()
	existing, _, err := key.GetStringValue("")
	if err != nil && !errors.Is(err, registry.ErrNotExist) {
		return err
	}
	if existing != "" && !sameManifest(existing, path) {
		return fmt.Errorf("Chrome 已登记其他来源的本机组件，请先检查当前用户的 Chrome 登记。")
	}
	return key.SetStringValue("", path)
}

func sameManifest(a, b string) bool {
	return filepath.IsAbs(a) && strings.EqualFold(filepath.Clean(a), filepath.Clean(b))
}

func checkChromeRegistration(path string) error {
	current, err := (userRegistration{}).current()
	if err != nil {
		return err
	}
	if !sameManifest(current, path) {
		return fmt.Errorf("Chrome 尚未登记当前用户的 ActSpace 浏览器组件，请在应用内修复连接。")
	}
	return nil
}

func installChromeHost(manifestPath, binaryPath, origin string, standalone bool) (installReport, error) {
	if standalone {
		return installNativeHostManifest(manifestPath, binaryPath, origin)
	}
	return registerChromeHost(userRegistration{}, manifestPath, binaryPath, origin)
}

func registerChromeHost(reg chromeRegistration, path, binary, origin string) (installReport, error) {
	if !filepath.IsAbs(path) || !filepath.IsAbs(binary) || origin != extensionOrigin(defaultExtensionID) {
		return installReport{}, errors.New("expected absolute host paths and the ActSpace Chrome extension")
	}
	info, err := os.Stat(binary)
	if err != nil || !info.Mode().IsRegular() || !strings.EqualFold(filepath.Ext(binary), ".exe") {
		return installReport{}, errors.New("expected a Windows browser bridge executable")
	}
	current, err := reg.current()
	if err != nil {
		return installReport{}, err
	}
	if current != "" && !sameManifest(current, path) {
		return installReport{}, errors.New("Chrome 已登记其他来源的本机组件，请先检查当前用户的 Chrome 登记。")
	}
	previous, err := readNativeHostManifest(path)
	if err == nil {
		if previous.Name != nativeHostName || previous.Type != "stdio" || !sameManifest(previous.Path, binary) ||
			len(previous.AllowedOrigins) != 1 || previous.AllowedOrigins[0] != origin {
			return installReport{}, errors.New("Chrome 本机组件清单来自其他来源，未覆盖。")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return installReport{}, err
	}
	report, err := installNativeHostManifest(path, binary, origin)
	if err != nil {
		return installReport{}, err
	}
	if current == "" {
		if err := reg.install(path); err != nil {
			return installReport{}, fmt.Errorf("登记当前用户的 Chrome 本机组件失败: %w", err)
		}
	}
	return report, nil
}
