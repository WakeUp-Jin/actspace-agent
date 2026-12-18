package main

import "golang.org/x/sys/unix"

func hostProcessStart(pid int) int64 {
	info, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil || info.Proc.P_pid != int32(pid) {
		return 0
	}
	return info.Proc.P_starttime.Nano()
}
