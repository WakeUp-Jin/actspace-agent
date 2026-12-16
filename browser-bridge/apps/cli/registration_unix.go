//go:build !windows

package main

func installChromeHost(manifestPath, binaryPath, origin string, _ bool) (installReport, error) {
	return installNativeHostManifest(manifestPath, binaryPath, origin)
}

// Chrome reads the manifest from the native messaging directory directly.
func checkChromeRegistration(string) error { return nil }
