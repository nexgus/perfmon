//go:build !darwin

package main

import "rsm/internal/settings"

// applyNativeLanguage 於 macOS 以外的平台不做任何事.
func applyNativeLanguage(settings.Language) {}
