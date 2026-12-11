package nimillm

import (
	"bytes"
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
)

// Use the provider's own file ticket for captured media on URL-only surfaces.
// Its signed PUT is a separate origin and receives no Connector headers.
func viduFileURI(ctx context.Context, d BaseDialect, target DialectTarget, media mediacustody.ResolvedMedia, item mediacustody.CapturedInput) (string, error) {
	if item.SourceKind == mediacustody.SourceKindHTTPSURL {
		return item.RemoteURL, nil
	}
	raw, mime, err := readDialectMediaBytes(ctx, d.ID(), media, item)
	if err != nil {
		return "", err
	}
	target.AuthKind = AuthKindToken
	var ticket struct {
		ID     string `json:"id"`
		PutURL string `json:"put_url"`
	}
	base := JoinURL(target.Endpoint, "/tools/v2/files/uploads")
	if _, _, err = doDialectJSONRequest(ctx, d, target, http.MethodPost, base, "", map[string]string{"scene": "avatar"}, &ticket); err != nil {
		return "", err
	}
	u, err := url.Parse(ticket.PutURL)
	if ValidateAsyncTaskID(ticket.ID) != nil || err != nil || u.Scheme != "https" || u.User != nil || u.Host == "" {
		return "", dialectWireDecodeError(d.ID(), "upload", "invalid provider upload ticket", nil)
	}
	client, req, err := newSecuredHTTPRequest(dialectRequestContext(ctx, target), http.MethodPut, ticket.PutURL, bytes.NewReader(raw))
	if err != nil {
		return "", dialectTransportError(ctx, d.ID(), err)
	}
	req.Header.Set("Content-Type", mime)
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return "", dialectTransportError(ctx, d.ID(), err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", d.NormalizeError(resp.StatusCode, nil, nil)
	}
	etag := resp.Header.Get("ETag")
	if etag == "" {
		return "", dialectWireDecodeError(d.ID(), "etag", "uploaded file has no ETag", nil)
	}
	var result struct {
		URI string `json:"uri"`
	}
	_, _, err = doDialectJSONRequest(ctx, d, target, http.MethodPut, base+"/"+url.PathEscape(ticket.ID)+"/finish", "", map[string]string{"id": ticket.ID, "etag": etag}, &result)
	if err != nil {
		return "", err
	}
	uri, err := url.Parse(result.URI)
	if err != nil || uri.Scheme != "ssupload" || uri.Query().Get("id") != ticket.ID {
		return "", dialectWireDecodeError(d.ID(), "uri", "provider returned an unrelated file reference", nil)
	}
	return result.URI, nil
}

func prepareViduAvatar(ctx context.Context, d BaseDialect, target DialectTarget, imageURI string) (readyID string, prepareErr error) {
	target.AuthKind = AuthKindToken
	var avatar struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	base := JoinURL(target.Endpoint, "/live/v1/avatars")
	if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodPost, base, "", map[string]string{"image_uri": imageURI}, &avatar); err != nil {
		return "", err
	}
	id := avatar.ID
	if ValidateAsyncTaskID(id) != nil {
		return "", dialectWireDecodeError(d.ID(), "avatar.id", "invalid portrait asset id", nil)
	}
	defer func() {
		if prepareErr != nil {
			_ = releaseViduAvatar(d, target, id)
		}
	}()
	for avatar.Status == "processing" || avatar.Status == "created" {
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(time.Second):
		}
		avatar.ID, avatar.Status = "", ""
		if _, _, err := doDialectJSONRequest(ctx, d, target, http.MethodGet, base+"/"+url.PathEscape(id), "", nil, &avatar); err != nil {
			return "", err
		}
		if avatar.ID != id {
			return "", dialectWireDecodeError(d.ID(), "avatar.id", "portrait asset id changed", nil)
		}
	}
	if !strings.EqualFold(avatar.Status, "success") {
		return "", dialectWireDecodeError(d.ID(), "avatar.status", "portrait asset was not prepared", nil)
	}
	return id, nil
}

func releaseViduAvatar(d BaseDialect, target DialectTarget, id string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	target.AuthKind = AuthKindToken
	_, _, err := doDialectJSONRequest(ctx, d, target, http.MethodDelete, JoinURL(target.Endpoint, "/live/v1/avatars/"+url.PathEscape(id)), "", nil, nil)
	return err
}
