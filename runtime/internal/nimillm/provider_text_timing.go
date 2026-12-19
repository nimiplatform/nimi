package nimillm

import (
	"context"
	"errors"
	"net"
	"net/http"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
)

type providerTextTimingKey struct{}

// ProviderTextTiming is local to one text execution. The HTTP hooks and
// the model stream share a clock and a lock, never a response or payload.
type ProviderTextTiming struct {
	http                            providerHTTPObservation
	firstEvent, firstTool, complete time.Time
	status                          int
	failure                         string
}

func WithProviderTextTiming(ctx context.Context) (context.Context, *ProviderTextTiming) {
	timing := &ProviderTextTiming{http: providerHTTPObservation{start: time.Now()}}
	return context.WithValue(ctx, providerTextTimingKey{}, timing), timing
}

func ProviderTextTimingFromContext(ctx context.Context) *ProviderTextTiming {
	timing, _ := ctx.Value(providerTextTimingKey{}).(*ProviderTextTiming)
	return timing
}

func (t *ProviderTextTiming) response(resp *http.Response, err error) {
	if t == nil {
		return
	}
	t.http.mu.Lock()
	defer t.http.mu.Unlock()
	if resp != nil {
		t.status = resp.StatusCode
	}
	switch {
	case err != nil:
		t.failure = textFailureClass(err)
	case t.status < 200 || t.status >= 300:
		t.failure = "http_status"
	}
}

// Restrict even transport classification to known values. In particular,
// a net.OpError's operation is an arbitrary string supplied by a transport.
func textFailureClass(err error) string {
	if errors.Is(err, endpointsec.ErrDNSResolution) {
		return "dns"
	}
	switch class := ProviderRequestFailureClass(err); class {
	case "canceled", "deadline", "dns", "tls", "timeout", "eof":
		return class
	}
	var network net.Error
	if errors.As(err, &network) {
		return "network"
	}
	if diag, ok := aidiagnostic.Extract(err); ok && diag.Layer.IsValid() {
		return diag.Layer.String()
	}
	return "other"
}

// ObserveDelta sees the private decoder event before its public projection.
// Headers, keepalives, response IDs and usage-only events are not output.
func (t *ProviderTextTiming) ObserveDelta(delta TextStreamDelta) {
	if t == nil {
		return
	}
	tool := delta.ToolCallName != "" || delta.ToolCallID != "" || delta.ToolCallArgumentsDelta != ""
	if !tool && delta.TextDelta == "" && delta.ReasoningDelta == "" && delta.ReasoningSummaryPart == "" &&
		delta.ReasoningSignatureDelta == "" && delta.ThoughtSignature == "" && delta.ReasoningBlock == nil {
		return
	}
	t.http.mu.Lock()
	defer t.http.mu.Unlock()
	now := time.Now()
	if t.firstEvent.IsZero() {
		t.firstEvent = now
	}
	if tool && t.firstTool.IsZero() {
		t.firstTool = now
	}
}

// Finish records a fully decoded response, not just receipt of HTTP headers.
func (t *ProviderTextTiming) Finish(err error) {
	if t == nil {
		return
	}
	t.http.mu.Lock()
	defer t.http.mu.Unlock()
	if err == nil || errors.Is(err, ErrTextOutputBudgetExhausted) {
		t.complete = time.Now()
	} else if t.failure == "" {
		t.failure = textFailureClass(err)
	}
}

// Fields contains only measured timings and fixed classifications. Phase
// durations are distinct from milestones relative to WithProviderTextTiming.
func (t *ProviderTextTiming) Fields() []any {
	if t == nil {
		return nil
	}
	o := &t.http
	o.mu.Lock()
	defer o.mu.Unlock()
	connection := "unobserved"
	if o.reused {
		connection = "reused"
	} else if !o.acquired.IsZero() {
		connection = "new"
	}
	stage := o.phase()
	switch {
	case !t.complete.IsZero():
		stage = "complete"
	case !t.firstTool.IsZero():
		stage = "tool"
	case !t.firstEvent.IsZero():
		stage = "model"
	case t.status != 0:
		stage = "response"
	case t.failure == "dns":
		stage = "dns"
	case !o.acquired.IsZero() && o.written.IsZero():
		stage = "writing_request"
	case stage == "before_connect" && !o.dnsStart.IsZero() && o.dnsDone.IsZero():
		stage = "dns"
	}
	fields := []any{"provider_connection", connection, "provider_stage", stage}
	add := func(key string, start, end time.Time) {
		if !start.IsZero() && !end.IsZero() && !end.Before(start) {
			fields = append(fields, key, end.Sub(start).Milliseconds())
		}
	}
	add("provider_dns_ms", o.dnsStart, o.dnsDone)
	if !o.reused {
		add("provider_connect_ms", o.connectStart, o.connectDone)
		add("provider_tls_ms", o.tlsStart, o.tlsDone)
	}
	add("provider_write_ms", o.start, o.written)
	add("provider_first_byte_ms", o.start, o.response)
	add("provider_first_event_ms", o.start, t.firstEvent)
	add("provider_first_tool_ms", o.start, t.firstTool)
	add("provider_complete_ms", o.start, t.complete)
	if t.status != 0 {
		fields = append(fields, "provider_http_status", t.status)
	}
	if t.failure != "" {
		fields = append(fields, "provider_failure_class", t.failure)
	}
	return fields
}
