//go:build !darwin && !linux && !windows

package main

// Other Unix targets can still confirm a missing PID with kill(pid, 0).
func hostProcessStart(int) int64 { return 0 }
