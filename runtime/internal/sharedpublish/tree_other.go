//go:build (!darwin && !windows) || (darwin && !cgo)

package sharedpublish

func prepareSharedLink(string, string) error { return nil }

func destinationPolicy(string) (func(string, bool) error, error) {
	return func(string, bool) error { return nil }, nil
}
