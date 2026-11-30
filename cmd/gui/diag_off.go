//go:build !diag

package main

import "github.com/wailsapp/wails/v3/pkg/application"

// diagStart 於一般建置不做任何事.
func diagStart() func() { return func() {} }

// diagAttach 於一般建置不做任何事.
func diagAttach(*application.App) {}
