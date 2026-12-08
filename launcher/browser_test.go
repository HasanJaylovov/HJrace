package main

import (
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestBrowserProfileDir(t *testing.T) {
	root := "/home/p/.config/LibreCorsa"
	cases := map[string]string{
		"/opt/google/chrome/chrome":                                      "/home/p/.config/LibreCorsa/browser",
		"/var/lib/snapd/snap/bin/chromium":                               "/home/p/snap/chromium/common/LibreCorsa",
		"/snap/bin/chromium":                                             "/home/p/snap/chromium/common/LibreCorsa",
		"/var/lib/flatpak/exports/bin/com.google.Chrome":                 "/home/p/.var/app/com.google.Chrome/config/LibreCorsa",
		"/home/p/.local/share/flatpak/exports/bin/org.chromium.Chromium": "/home/p/.var/app/org.chromium.Chromium/config/LibreCorsa",
	}
	for browser, want := range cases {
		if got := filepath.ToSlash(browserProfileDir(browser, "/home/p", root)); got != want {
			t.Errorf("browserProfileDir(%q) = %q, want %q", browser, got, want)
		}
	}
	// Another data folder takes the profile along; a sandboxed browser's stays in its sandbox
	if got := filepath.ToSlash(browserProfileDir("/opt/google/chrome/chrome", "/home/p", "/mnt/games/LibreCorsa")); got != "/mnt/games/LibreCorsa/browser" {
		t.Errorf("profile in another data folder = %q", got)
	}
	if got := filepath.ToSlash(browserProfileDir("/snap/bin/chromium", "/home/p", "/mnt/games/LibreCorsa")); got != "/home/p/snap/chromium/common/LibreCorsa" {
		t.Errorf("a Snap's profile with another data folder = %q", got)
	}
}

func TestStartReportsAQuickFailure(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses sh")
	}
	if _, err := start("sh", "-c", "exit 3"); err == nil {
		t.Error("a program that quits with an error at once counts as started")
	}
	proc, err := start("sh", "-c", "exit 0")
	if err != nil {
		t.Errorf("a program that hands over and quits cleanly counts as failed: %v", err)
	}
	if proc != nil {
		t.Error("a program that handed over is watched")
	}
}

func TestStartWatchesABrowserThatStays(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses sh")
	}
	proc, err := start("sh", "-c", "sleep 3")
	if err != nil || proc == nil || proc.pid <= 0 {
		t.Fatalf("a program still running after the grace isn't watched: %v %v", proc, err)
	}
	select {
	case <-proc.exited:
		t.Fatal("it ended at once")
	default:
	}
	select {
	case <-proc.exited:
	case <-time.After(5 * time.Second):
		t.Fatal("its end wasn't seen")
	}
}

func TestWatchPID(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses sleep")
	}
	cmd := exec.Command("sleep", "30")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	proc := watchPID(cmd.Process.Pid)
	if proc == nil {
		t.Fatal("a running process isn't watched")
	}
	cmd.Process.Kill()
	cmd.Wait()
	select {
	case <-proc.exited:
	case <-time.After(5 * time.Second):
		t.Fatal("its end wasn't seen")
	}
	if watchPID(cmd.Process.Pid) != nil {
		t.Error("a process that ended is watched")
	}
}
