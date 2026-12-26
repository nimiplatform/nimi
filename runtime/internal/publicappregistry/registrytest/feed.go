// Package registrytest signs in-memory desktop snapshots for package tests.
// No production target imports this package.
package registrytest

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const Root = "https://registry.nimi.ai/desktop/v1/"
const Current = Root + "current.json"

var signingKey = sync.OnceValue(func() ed25519.PrivateKey {
	_, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		panic(err)
	}
	return key
})
var generation atomic.Uint64

func PublicKey() ed25519.PublicKey { return signingKey().Public().(ed25519.PublicKey) }
func Hash(raw []byte) string       { return fmt.Sprintf("%x", sha256.Sum256(raw)) }
func JSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}
func Sign(payload any) []byte {
	raw := JSON(payload)
	return JSON(map[string]any{"kid": "registry-v1", "payload": raw, "signature": ed25519.Sign(signingKey(), raw)})
}

func Head(commit string, body []byte) []byte {
	now := time.Now().Unix()
	return Sign(map[string]any{"schema": "nimi-desktop/v1", "repository": "nimiplatform/nimi-app-registry", "generation": generation.Add(1),
		"commit": commit, "issued": now, "expires": now + 30*86400, "targets": map[string]any{"sha256": Hash(body), "size": len(body)}})
}

func Response(req *http.Request, body []byte) *http.Response {
	status := http.StatusOK
	if body == nil {
		status = http.StatusNotFound
	}
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(body)), ContentLength: int64(len(body)), Request: req}
}

// Serve builds the signed response from the test publisher's immutable release records.
func Serve(req *http.Request, commit string, docs map[string][]byte, source []byte) (*http.Response, error) {
	var data struct {
		Apps map[string]struct {
			Visibility string `json:"visibility"`
			KillSwitch any    `json:"kill_switch"`
			Targets    map[string]struct {
				Path string `json:"path"`
				ID   string `json:"descriptor_id"`
			} `json:"latest_admitted_release_by_target"`
		}
	}
	if err := json.Unmarshal(source, &data); err != nil {
		return nil, err
	}
	apps := map[string]any{}
	for id, row := range data.Apps {
		targets := map[string]any{}
		for tid, ptr := range row.Targets {
			raw := docs[ptr.Path]
			targets[tid] = map[string]any{"version": strings.TrimPrefix(ptr.ID, id+"@"), "descriptor_sha256": Hash(raw), "descriptor_bytes": max(len(raw), 1)}
		}
		apps[id] = map[string]any{"visibility": row.Visibility, "origin": "community", "kill_switch": row.KillSwitch, "targets": targets}
	}
	b := JSON(map[string]any{"schema": 1, "apps": apps})
	switch req.URL.String() {
	case Current:
		return Response(req, Head(commit, b)), nil
	case Root + "indexes/" + Hash(b) + ".json":
		return Response(req, b), nil
	}
	for name, raw := range docs {
		if strings.HasPrefix(name, "descriptors/") && req.URL.String() == Root+"descriptors/"+Hash(raw)+".json" {
			return Response(req, raw), nil
		}
	}
	return Response(req, nil), nil
}
