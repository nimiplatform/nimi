package endpointsec

import (
	"context"
	"errors"
	"net"
	"net/http/httptrace"
	"testing"
)

func TestLookupTracePreservesDestinationPolicyAndHidesIdentifiers(t *testing.T) {
	requestErr := errors.New("do not dial")
	dial := func(_ context.Context, _, address string) (net.Conn, error) {
		if address != "192.0.2.1:443" && address != "8.8.8.8:443" {
			t.Fatalf("unverified host reached dial: %s", address)
		}
		return nil, requestErr
	}
	for _, scenario := range []string{"preflight", "direct", "proxy", "literal", "rejected", "lookup_failure"} {
		t.Run(scenario, func(t *testing.T) {
			var start, done int
			ctx := httptrace.WithClientTrace(context.Background(), &httptrace.ClientTrace{
				DNSStart: func(info httptrace.DNSStartInfo) {
					start++
					if info.Host != "" {
						t.Fatal("trace contains destination")
					}
				},
				DNSDone: func(info httptrace.DNSDoneInfo) {
					done++
					if len(info.Addrs) != 0 || (info.Err != nil && info.Err != ErrDNSResolution) {
						t.Fatal("trace contains query data")
					}
					if (info.Err != nil) != (scenario == "lookup_failure") {
						t.Fatal("incorrect trace resolution outcome")
					}
				},
			})
			resolver := testResolver{lookup: func(_ context.Context, host string) ([]string, error) {
				if host != "private.invalid" {
					t.Fatal("unexpected lookup")
				}
				switch scenario {
				case "rejected":
					return []string{"169.254.169.254"}, nil
				case "lookup_failure":
					return nil, &net.DNSError{Name: host, Err: "details"}
				default:
					return []string{"8.8.8.8"}, nil
				}
			}}
			switch scenario {
			case "preflight":
				if _, _, err := ResolveValidatedEndpoint(ctx, resolver, "https://private.invalid", false); err != nil {
					t.Fatal(err)
				}
			case "literal":
				if _, _, err := ResolveValidatedEndpoint(ctx, resolver, "https://8.8.8.8", false); err != nil {
					t.Fatal(err)
				}
				if start != 0 || done != 0 {
					t.Fatal("literal address produced a DNS observation")
				}
				return
			case "proxy":
				if _, err := NewProxySafeDialContext(resolver, dial)(ctx, "tcp", "private.invalid:443"); !errors.Is(err, requestErr) {
					t.Fatal(err)
				}
			default:
				want := requestErr
				if scenario == "rejected" {
					want = ErrEndpointPolicy
				}
				if scenario == "lookup_failure" {
					want = ErrDNSResolution
				}
				if _, err := newTargetSafeDialContext(resolver, dial, false)(ctx, "tcp", "private.invalid:443"); !errors.Is(err, want) {
					t.Fatalf("got %v want %v", err, want)
				}
			}
			if start != 1 || done != 1 {
				t.Fatalf("trace hooks %d/%d", start, done)
			}
		})
	}
}
