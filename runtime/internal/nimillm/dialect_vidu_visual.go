package nimillm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/endpointsec"
)

const ViduPortraitDialectID = "vidu.portrait"

type ViduPortraitDialect struct{ viduTaskDialect }

func NewViduPortraitDialect() *ViduPortraitDialect {
	return &ViduPortraitDialect{viduTaskDialect{id: ViduPortraitDialectID, capability: "video.portrait.animate", mime: "video/mp4", maxBytes: maxDialectVideoRespBytes}}
}

type viduRTC struct {
	Provider  string      `json:"provider"`
	AppID     string      `json:"app_id"`
	ChannelID string      `json:"channel_id"`
	UserID    string      `json:"user_id"`
	Token     string      `json:"token"`
	Expiry    json.Number `json:"token_expire_at"`
	RenderUID string      `json:"render_uid"`
}

type viduLive struct {
	ID      string       `json:"id"`
	Status  string       `json:"status"`
	Model   string       `json:"model"`
	Seconds *json.Number `json:"billed_seconds"`
	Credits *json.Number `json:"credits_cost"`
}

// VisualControl is a live provider control connection. Presentation credentials
// are returned separately and never enter receipts, jobs or event streams.
type VisualControl interface {
	ChangeScene(context.Context, *runtimev1.AppendVisualSessionInputRequest, []string) error
	Append(context.Context, *runtimev1.AppendVisualSessionInputRequest) error
	Interrupt(context.Context, uint64) (uint64, error)
	Close(ctx context.Context) (VisualAccounting, error)
	InputAudio() *runtimev1.AiRealtimeAudioFormat
	EndReason() runtimev1.VisualSessionEndReason
	Done() <-chan struct{}
}

type VisualAccounting struct {
	Ended         bool
	BilledSeconds *uint64
	CreditsCost   *float64
}

type ViduVisualSession struct {
	dialect                            BaseDialect
	form                               string
	pending                            *visualCommandReceipt
	pendingSequence                    uint64
	target                             DialectTarget
	liveID                             string
	clientSecret                       string
	ownedAvatar                        string
	connID                             uint64
	conn                               *websocket.Conn
	transport                          net.Conn
	mu                                 sync.Mutex
	generation, sequence, wireSequence uint64
	closed                             bool
	done                               chan struct{}
	accounted                          chan struct{}
	bill                               VisualAccounting
	endReason                          runtimev1.VisualSessionEndReason
	closeErr                           error
}

func openViduLive(ctx context.Context, d BaseDialect, target DialectTarget, path, form string, body map[string]any, ownedID string) (VisualControl, *runtimev1.VisualPresentation, error) {
	var reply struct {
		Live         viduLive        `json:"live"`
		ClientSecret string          `json:"client_secret"`
		RTC          json.RawMessage `json:"managed_rtc"`
		Room         json.RawMessage `json:"rtc"`
		RenderUID    string          `json:"render_uid"`
	}
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, JoinURL(target.Endpoint, path), "", body, &reply); err != nil {
		if ownedID != "" {
			_ = releaseViduAvatar(context.Background(), d, target, ownedID)
		}
		return nil, nil, err
	}
	if err := ValidateAsyncTaskID(reply.Live.ID); err != nil {
		if ownedID != "" {
			_ = releaseViduAvatar(context.Background(), d, target, ownedID)
		}
		return nil, nil, dialectWireDecodeError(d.ID(), "live.id", "missing or invalid visual session id", nil)
	}
	s := &ViduVisualSession{dialect: d, target: target, form: form, liveID: reply.Live.ID, clientSecret: reply.ClientSecret, ownedAvatar: ownedID, connID: 1, generation: 1, done: make(chan struct{})}
	fail := func(err error) (VisualControl, *runtimev1.VisualPresentation, error) {
		_, closeErr := s.Close(context.Background())
		return nil, nil, errors.Join(err, closeErr)
	}
	var rtc viduRTC
	if form != "component" {
		reply.RTC = reply.Room
	}
	if err := json.Unmarshal(reply.RTC, &rtc); err != nil {
		return fail(dialectWireDecodeError(d.ID(), "managed_rtc", "invalid channel credentials", nil))
	}
	expiry, err := rtc.Expiry.Int64()
	if form == "editing" {
		rtc.RenderUID = reply.RenderUID
		if rtc.RenderUID == "" {
			return fail(dialectWireDecodeError(d.ID(), "render_uid", "missing edited stream participant", nil))
		}
	}
	if reply.Live.Model != wireModelID(target) || rtc.Provider != "artc" || rtc.AppID == "" || rtc.ChannelID == "" || rtc.UserID == "" || rtc.Token == "" || err != nil || expiry <= time.Now().Unix() {
		return fail(dialectWireDecodeError(d.ID(), "managed_rtc", "visual session did not supply the negotiated model and usable channel credentials", nil))
	}
	if err := s.connect(ctx); err != nil {
		return fail(err)
	}
	go s.readControl(s.conn)
	return s, &runtimev1.VisualPresentation{ApplicationId: rtc.AppID, ChannelId: rtc.ChannelID, ParticipantId: rtc.UserID, JoinToken: rtc.Token, ExpiresAtUnixSeconds: expiry, RenderParticipantId: rtc.RenderUID, Transport: rtc.Provider}, nil
}

func (s *ViduVisualSession) connect(ctx context.Context) error {
	path := "/live/v1/external-lives/" + url.PathEscape(s.liveID) + "/stream"
	if s.form == "hosted" {
		path = "/live/ws/live/connect"
	} else if s.form == "editing" {
		path = "/live/s_editing/realtime/" + url.PathEscape(s.liveID) + "/stream"
	}
	p, err := url.Parse(JoinURL(s.target.Endpoint, path))
	if err != nil {
		return errors.New("invalid visual control destination")
	}
	if p.Scheme == "https" {
		p.Scheme = "wss"
	} else if p.Scheme == "http" && s.target.AllowLoopback {
		p.Scheme = "ws"
	} else {
		return errors.New("visual control requires TLS")
	}
	query := url.Values{"conn_id": {strconv.FormatUint(s.connID, 10)}}
	if s.form == "hosted" {
		query.Set("live_id", s.liveID)
	}
	headers := make(http.Header)
	if s.clientSecret != "" {
		query.Set("client_secret", s.clientSecret)
	} else if s.target.AuthKind == AuthKindRawKey {
		headers.Set("Authorization", s.target.APIKey)
	} else {
		headers.Set("Authorization", "Token "+s.target.APIKey)
	}
	p.RawQuery = query.Encode()
	pool := resolvePooledOutboundTransport(ctx, s.target.AllowLoopback)
	conn, transport, err := endpointsec.DialServerWebSocketWithProxy(ctx, p.String(), headers, s.target.AllowLoopback, pool.ProxyResolver())
	if err != nil {
		return errors.New("visual control handshake failed")
	}
	s.conn, s.transport = conn, transport
	conn.SetReadLimit(16 << 20)
	deadline := time.Now().Add(30 * time.Second)
	if end, ok := ctx.Deadline(); ok && end.Before(deadline) {
		deadline = end
	}
	if err := conn.SetReadDeadline(deadline); err != nil {
		return err
	}
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := s.control(1, map[string]any{"conn_init": map[string]int{"version": 1}}); err != nil {
			return err
		}
		var response struct {
			Type    int `json:"type"`
			Payload struct {
				Ack struct {
					Success bool   `json:"success"`
					Code    string `json:"error_code"`
				} `json:"conn_init_ack"`
			} `json:"payload"`
		}
		if err := conn.ReadJSON(&response); err != nil {
			return errors.New("visual session initialization failed")
		}
		if response.Type != 2 {
			return errors.New("unexpected visual initialization response")
		}
		if response.Payload.Ack.Success {
			return conn.SetReadDeadline(time.Time{})
		}
		if response.Payload.Ack.Code != "NOT_READY" || time.Now().After(deadline) {
			return errors.New("visual session was not ready")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func (s *ViduVisualSession) control(kind int, payload any) error {
	s.wireSequence++
	if err := s.conn.SetWriteDeadline(time.Now().Add(3 * time.Second)); err != nil {
		return err
	}
	return s.conn.WriteJSON(map[string]any{"type": kind, "live_id": s.liveID, "conn_id": strconv.FormatUint(s.connID, 10), "seq_id": s.wireSequence, "payload": payload})
}

func (s *ViduVisualSession) readControl(conn *websocket.Conn) {
	// Gorilla services WebSocket ping frames (including pong writes) in ReadMessage.
	for {
		_, msg, err := conn.ReadMessage()
		if err != nil {
			break
		}
		var event struct {
			Type     int    `json:"type"`
			LiveID   string `json:"live_id"`
			ConnID   string `json:"conn_id"`
			Sequence uint64 `json:"seq_id"`
			Payload  struct {
				Message struct {
					Source  string `json:"source"`
					Success *bool  `json:"success"`
				} `json:"msg"`
				Ack struct {
					Success *bool `json:"success"`
				} `json:"prompt_operation_ack"`
			} `json:"payload"`
		}
		if json.Unmarshal(msg, &event) != nil || event.Type == 6 {
			break
		}
		s.mu.Lock()
		if p := s.pending; p != nil && !s.closed && p.generation == s.generation && s.pendingSequence == event.Sequence && event.LiveID == s.liveID && (event.ConnID == "" || event.ConnID == strconv.FormatUint(s.connID, 10)) {
			v := event.Payload.Message.Success
			if event.Type == 104 && p.source == event.Payload.Message.Source && v != nil {
				select {
				case p.result <- *v:
				default:
				}
			} else if event.Type == 12 && p.source == "prompt_operation" && event.Payload.Ack.Success != nil && !*event.Payload.Ack.Success {
				select {
				case p.result <- false:
				default:
				}
			}
		}
		s.mu.Unlock()
	}
	_, _ = s.end(context.Background(), runtimev1.VisualSessionEndReason_VISUAL_SESSION_END_REASON_REMOTE_DISCONNECTED)
}

func (s *ViduVisualSession) Done() <-chan struct{} { return s.done }

// EndReason is published before Done closes and remains immutable thereafter.
func (s *ViduVisualSession) EndReason() runtimev1.VisualSessionEndReason { return s.endReason }

func (s *ViduVisualSession) InputAudio() *runtimev1.AiRealtimeAudioFormat {
	if s.form != "component" {
		return nil
	}
	return &runtimev1.AiRealtimeAudioFormat{
		Codec:        runtimev1.AiRealtimeAudioCodec_AI_REALTIME_AUDIO_CODEC_PCM_S16LE,
		SampleRateHz: 24000, ChannelCount: 1, FrameDurationMs: 100, MaximumFrameBytes: 4800,
	}
}

func (s *ViduVisualSession) Append(ctx context.Context, req *runtimev1.AppendVisualSessionInputRequest) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	if s.closed || req.GetGeneration() != s.generation || req.GetSequence() <= s.sequence {
		return errors.New("visual input generation or sequence is stale")
	}
	var err error
	switch frame := req.GetInput().(type) {
	case *runtimev1.AppendVisualSessionInputRequest_PcmAudio:
		if s.form != "component" {
			return errors.New("this session receives media through RTC")
		}
		if size := len(frame.PcmAudio); size == 0 || size > 4800 || size%2 != 0 {
			return errors.New("expected at most 100 ms of 24 kHz mono PCM S16LE")
		}
		err = s.conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
		if err == nil {
			err = s.conn.WriteMessage(websocket.BinaryMessage, frame.PcmAudio)
		}
	case *runtimev1.AppendVisualSessionInputRequest_ReplyText:
		if s.form != "component" {
			return errors.New("this session owns its dialogue")
		}
		err = s.textControl(10, req.Sequence, frame.ReplyText)
	case *runtimev1.AppendVisualSessionInputRequest_Action:
		if s.form != "component" {
			return errors.New("the selected session does not accept action text")
		}
		err = s.textControl(9, req.Sequence, frame.Action)
	case *runtimev1.AppendVisualSessionInputRequest_UserText:
		if s.form != "hosted" || strings.TrimSpace(frame.UserText) == "" || len(frame.UserText) > 32768 {
			return errors.New("invalid hosted dialogue input")
		}
		err = s.textControl(99, req.Sequence, frame.UserText)
	default:
		return errors.New("missing visual input")
	}
	if err != nil {
		return err
	}
	s.sequence = req.Sequence
	return nil
}

func (s *ViduVisualSession) textControl(kind int, sequence uint64, text string) error {
	if strings.TrimSpace(text) == "" || len(text) > 32<<10 {
		return errors.New("invalid visual session text")
	}
	return s.control(kind, map[string]any{"text_msg": map[string]any{"msg_id": fmt.Sprintf("%d-%d", s.generation, sequence), "content": text, "timestamp": time.Now().UnixMilli()}})
}

func (s *ViduVisualSession) Interrupt(ctx context.Context, generation uint64) (uint64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if s.closed || generation != s.generation {
		return 0, errors.New("visual generation is stale")
	}
	s.generation++
	if s.pending != nil {
		select {
		case s.pending.result <- false:
		default:
		}
		s.pending = nil
	}
	s.sequence = 0
	if err := s.control(7, struct{}{}); err != nil {
		go func() { _, _ = s.Close(context.Background()) }()
		return 0, err
	}
	return s.generation, nil
}

func (s *ViduVisualSession) Close(ctx context.Context) (VisualAccounting, error) {
	return s.end(ctx, runtimev1.VisualSessionEndReason_VISUAL_SESSION_END_REASON_CLOSED)
}

func (s *ViduVisualSession) end(parent context.Context, reason runtimev1.VisualSessionEndReason) (VisualAccounting, error) {
	s.mu.Lock()
	if s.closed {
		accounted := s.accounted
		s.mu.Unlock()
		select {
		case <-accounted:
			return s.bill, s.closeErr
		case <-parent.Done():
			return VisualAccounting{}, parent.Err()
		}
	}
	s.accounted = make(chan struct{})
	defer close(s.accounted)
	ctx, cancel := context.WithTimeout(parent, 40*time.Second)
	defer cancel()
	s.closed = true
	s.endReason = reason
	close(s.done)
	sent := false
	hangup := map[string]any{"hangup": map[string]string{"hangup_reason": "client_hangup"}}
	if s.conn != nil {
		sent = s.control(5, hangup) == nil
		_ = s.transport.Close()
		s.conn = nil
		s.transport = nil
	}
	s.mu.Unlock()
	// A closed socket cannot carry hangup. Confirm state first, then reclaim
	// control once if the room is still billable.
	reclaimed := false
	sentAt := time.Now()
	for ctx.Err() == nil {
		var result struct {
			Live viduLive `json:"live"`
		}
		_, _, err := doDialectJSONRequest(ctx, s.dialect, s.target, http.MethodGet, JoinURL(s.target.Endpoint, "/live/v1/lives/"+url.PathEscape(s.liveID)), "", nil, &result)
		if err == nil && result.Live.Status == "ended" {
			bill := VisualAccounting{Ended: true}
			if result.Live.Seconds != nil {
				v, e := strconv.ParseUint(result.Live.Seconds.String(), 10, 64)
				if e == nil {
					bill.BilledSeconds = &v
				} else {
					s.closeErr = errors.New("invalid provider billed seconds")
				}
			}
			if result.Live.Credits != nil {
				v, e := result.Live.Credits.Float64()
				if e == nil {
					bill.CreditsCost = &v
				} else {
					s.closeErr = errors.Join(s.closeErr, errors.New("invalid provider credits"))
				}
			}
			s.bill = bill
			break
		}
		if !reclaimed && err == nil && result.Live.Status != "ending" && (!sent || time.Since(sentAt) >= 5*time.Second) {
			reclaimed = true
			// The replacement socket belongs only to this hangup. Never
			// publish it to the original reader or command handlers.
			recovery := ViduVisualSession{
				liveID: s.liveID, form: s.form, clientSecret: s.clientSecret,
				target: s.target, connID: s.connID + 1,
			}
			if recovery.connect(ctx) == nil {
				_ = recovery.control(5, hangup)
			}
			if recovery.transport != nil {
				_ = recovery.transport.Close()
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(500 * time.Millisecond):
		}
	}
	if !s.bill.Ended && s.closeErr == nil {
		s.closeErr = errors.New("remote end unconfirmed")
	}
	if s.ownedAvatar != "" {
		if err := releaseViduAvatar(parent, s.dialect, s.target, s.ownedAvatar); err != nil {
			s.closeErr = errors.Join(s.closeErr, err)
		}
		s.ownedAvatar = ""
	}
	s.target = DialectTarget{}
	s.clientSecret = ""
	return s.bill, s.closeErr
}
