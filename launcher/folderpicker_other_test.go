//go:build !windows

package main

import (
	"errors"
	"slices"
	"testing"
)

func TestFolderDialogCommand(t *testing.T) {
	none := func(string) (string, error) { return "", errors.New("not found") }
	only := func(want string) func(string) (string, error) {
		return func(name string) (string, error) {
			if name == want {
				return "/usr/bin/" + name, nil
			}
			return "", errors.New("not found")
		}
	}
	start := `/home/p/it's "here"`
	name, args := folderDialogCommand("darwin", start, none)
	// The prompt and the folder are arguments of their own, after the script
	if name != "/usr/bin/osascript" || !slices.Equal(args[len(args)-3:], []string{"--", folderDialogPrompt, start}) {
		t.Errorf("macOS: %s %q", name, args)
	}
	for _, a := range args[:len(args)-3] {
		if a == start {
			t.Error("the folder is in the script")
		}
	}
	if name, args := folderDialogCommand("linux", start, only("zenity")); name != "/usr/bin/zenity" || !slices.Contains(args, "--directory") || !slices.Contains(args, "--filename="+start+"/") {
		t.Errorf("zenity: %s %q", name, args)
	}
	if name, args := folderDialogCommand("linux", start, only("kdialog")); name != "/usr/bin/kdialog" || args[len(args)-1] != start {
		t.Errorf("kdialog: %s %q", name, args)
	}
	if name, _ := folderDialogCommand("linux", start, none); name != "" {
		t.Errorf("none: %s", name)
	}
}

func TestFolderDialogCancelled(t *testing.T) {
	if !folderDialogCancelled("linux", 1, "") {
		t.Error("linux exit 1 should count as cancel")
	}
	for _, code := range []int{-1, 2, 5, 127, 255} {
		if folderDialogCancelled("linux", code, "") {
			t.Errorf("linux exit %d should be an error, not cancel", code)
		}
	}
	if !folderDialogCancelled("darwin", 1, "execution error: User canceled. (-128)") {
		t.Error("darwin -128 should count as cancel")
	}
	if folderDialogCancelled("darwin", 1, "execution error: some other failure") {
		t.Error("darwin non-128 error should not count as cancel")
	}
	if folderDialogCancelled("darwin", -1, "(-128)") {
		t.Error("darwin signal kill should not count as cancel")
	}
}
