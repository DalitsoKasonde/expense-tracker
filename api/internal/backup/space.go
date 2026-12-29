package backup

import "syscall"

// FreeSpace is how many bytes can still be written to the disk a folder is on.
func FreeSpace(directory string) (int64, error) {
	var disk syscall.Statfs_t
	if err := syscall.Statfs(directory, &disk); err != nil {
		return 0, err
	}
	return int64(disk.Bavail) * int64(disk.Bsize), nil
}
