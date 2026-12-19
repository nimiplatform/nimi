package nimillm

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptrace"
	"strings"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

func textTimingFields(timing *ProviderTextTiming) map[string]any {
	fields := timing.Fields()
	output := make(map[string]any)
	for i := 0; i < len(fields); i += 2 {
		output[fields[i].(string)] = fields[i+1]
	}
	return output
}

func TestProviderTextTimingMilestonesAreMeasuredAndPrivate(t *testing.T) {
	ctx, timing := WithProviderTextTiming(context.Background())
	if ProviderTextTimingFromContext(ctx) != timing {
		t.Fatal("lost request scope")
	}
	timing.ObserveDelta(TextStreamDelta{ProviderResponseID: "private-id", Usage: &runtimev1.UsageStats{}})
	empty := textTimingFields(timing)
	if len(empty) != 2 || empty["provider_connection"] != "unobserved" {
		t.Fatalf("fabricated milestones: %v", empty)
	}
	dispatched := false
	trace := httptrace.ContextClientTrace(timing.http.trace(WithProviderDispatchObserver(ctx, func() { dispatched = true })))
	trace.DNSStart(httptrace.DNSStartInfo{Host: "private-host"})
	trace.DNSDone(httptrace.DNSDoneInfo{})
	firstLookup := timing.http.dnsDone
	trace.DNSStart(httptrace.DNSStartInfo{Host: "private-host"})
	trace.DNSDone(httptrace.DNSDoneInfo{})
	if firstLookup != timing.http.dnsDone {
		t.Fatal("repeated resolution overwrote initial timing")
	}
	trace.ConnectStart("tcp", "private-address")
	trace.ConnectDone("tcp", "private-address", nil)
	trace.TLSHandshakeStart()
	trace.TLSHandshakeDone(tls.ConnectionState{}, nil)
	trace.GotConn(httptrace.GotConnInfo{})
	if !dispatched {
		t.Fatal("timing disabled dispatch observer")
	}
	trace.WroteRequest(httptrace.WroteRequestInfo{})
	trace.GotFirstResponseByte()
	timing.response(&http.Response{StatusCode: 200, Header: http.Header{"Request-Id": {"private-header"}}}, nil)
	if textTimingFields(timing)["provider_complete_ms"] != nil {
		t.Fatal("headers treated as terminal")
	}
	timing.ObserveDelta(TextStreamDelta{ReasoningSignatureDelta: "private-signature"})
	first := timing.firstEvent
	timing.ObserveDelta(TextStreamDelta{ToolCallName: "private-name", ToolCallArgumentsDelta: "private-args"})
	tool := timing.firstTool
	timing.ObserveDelta(TextStreamDelta{ToolCallArgumentsDelta: "private-more"})
	if first.IsZero() || tool.IsZero() || first != timing.firstEvent || tool != timing.firstTool {
		t.Fatal("first event was overwritten")
	}
	timing.Finish(nil)
	fields := textTimingFields(timing)
	if fields["provider_stage"] != "complete" || fields["provider_connection"] != "new" || strings.Contains(fmt.Sprint(fields), "private") {
		t.Fatalf("unexpected timing fields: %v", fields)
	}
	for _, key := range []string{"dns", "connect", "tls", "write", "first_byte", "first_event", "first_tool", "complete"} {
		if ms, ok := fields["provider_"+key+"_ms"].(int64); !ok || ms < 0 {
			t.Errorf("missing %s: %v", key, fields)
		}
	}
}

func TestProviderTextTimingFailureNeverIncludesTransportText(t *testing.T) {
	ctx, timing := WithProviderTextTiming(context.Background())
	trace := httptrace.ContextClientTrace(timing.http.trace(ctx))
	trace.DNSStart(httptrace.DNSStartInfo{Host: "private-host"})
	trace.DNSDone(httptrace.DNSDoneInfo{Err: errors.New("private-host")})
	timing.Finish(&net.DNSError{Name: "private-host", Err: "unsafe"})
	fields := textTimingFields(timing)
	if fields["provider_stage"] != "dns" || fields["provider_failure_class"] != "dns" || fields["provider_complete_ms"] != nil || fields["provider_dns_ms"] != nil {
		t.Fatalf("unexpected DNS observation: %v", fields)
	}
	_, other := WithProviderTextTiming(context.Background())
	other.Finish(&net.OpError{Op: "private-operation", Err: errors.New("private-cause")})
	if strings.Contains(fmt.Sprint(other.Fields()), "private") || textTimingFields(other)["provider_failure_class"] != "network" {
		t.Fatal("transport details escaped")
	}
}
