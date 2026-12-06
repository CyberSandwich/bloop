package main

import (
	"os"
	"strings"
	"testing"
)

// CONV-03: the registry every job profile is seeded with carries the macro lockdown. That it takes
// effect inside LibreOffice is shown by the corpus macro fixtures, not here.
func TestCONV03RegistryLocksMacrosDown(t *testing.T) {
	b, err := os.ReadFile("lo-registry.xcu")
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range map[string]string{
		"MacroSecurityLevel":     "<value>3</value>",
		"DisableMacrosExecution": "<value>true</value>",
		"SecureURL":              "<value/>", // no trusted locations
	} {
		want := `<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="` + name + `" oor:op="fuse">` + value + `</prop></item>`
		if !strings.Contains(string(b), want) {
			t.Errorf("lo-registry.xcu lacks %s = %s", name, value)
		}
	}
}
