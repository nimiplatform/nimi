// Package bedrocktarget owns non-secret Bedrock invocation identity. Catalog
// model identity and an explicitly selected inference profile remain distinct.
package bedrocktarget

import (
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strings"
	"unicode"
)

var (
	modelToken      = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:-]*$`)
	invocationToken = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$`)
)

// Endpoint validates a Bedrock Runtime resource root, supporting commercial AWS,
// GovCloud, China, and VPC endpoints under standard outbound-security policy,
// stripping recognized API base suffixes.
func Endpoint(raw string) (string, error) {
	u, err := url.Parse(raw)
	invalid := fmt.Errorf("use an AWS Bedrock Runtime resource endpoint")
	if err != nil || raw == "" || raw != strings.TrimSpace(raw) || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.RawPath != "" || u.Host == "" {
		return "", invalid
	}
	host := u.Hostname()
	if host == "" || strings.ContainsFunc(host, unicode.IsSpace) {
		return "", invalid
	}
	local := host == "localhost" || (net.ParseIP(host) != nil && net.ParseIP(host).IsLoopback())
	if u.Scheme != "https" && !(local && u.Scheme == "http") {
		return "", invalid
	}
	switch strings.TrimRight(u.Path, "/") {
	case "", "/openai/v1", "/anthropic", "/anthropic/v1":
	default:
		return "", invalid
	}
	u.Path = ""
	return u.String(), nil
}

// ControlEndpoint is the same AWS region's Bedrock control plane. Its native
// read-only foundation-models operation is distinct from inference /models,
// which Bedrock Runtime does not implement.
func ControlEndpoint(endpoint string) string {
	u, _ := url.Parse(endpoint) // Endpoint has already validated this value.
	if strings.HasPrefix(u.Host, "bedrock-runtime.") {
		u.Host = "bedrock." + strings.TrimPrefix(u.Host, "bedrock-runtime.")
	}
	u.Path = "/foundation-models"
	return u.String()
}

// ValidInvocation performs structured token syntax validation for a Bedrock
// base model ID and its invocation/inference-profile ID without static model
// allowlists or regional prefix hardcoding.
func ValidInvocation(model, invocation string) bool {
	if model == "" || invocation == "" || len(model) > 256 || len(invocation) > 256 {
		return false
	}
	if model != strings.TrimSpace(model) || invocation != strings.TrimSpace(invocation) {
		return false
	}
	if strings.ContainsFunc(model, unicode.IsControl) || strings.ContainsFunc(invocation, unicode.IsControl) {
		return false
	}
	if strings.Contains(invocation, "..") || strings.Contains(model, "..") {
		return false
	}
	return modelToken.MatchString(model) && invocationToken.MatchString(invocation)
}

// InvocationRegionAllowed validates that the endpoint is a valid Bedrock Runtime
// URL and the invocation syntax is well-formed. Regional availability is
// adjudicated by AWS Bedrock Runtime at execution time.
func InvocationRegionAllowed(endpoint, model, invocation string) bool {
	if _, err := Endpoint(endpoint); err != nil {
		return false
	}
	return ValidInvocation(model, invocation)
}
