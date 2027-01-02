package account

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"syscall"
	"time"

	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/jsonstrict"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/realmmedia"
)

// This is a private acquisition operation. Only the media selected in the
// verified source can be handed to the download step, never a bearer or WAV.
type PartnerRendition struct {
	Delivery    *runtimev1.RealmMediaDelivery
	ExternalURL string
}

func (s *Service) PartnerRenditions(ctx context.Context, accountID string, ref RealmSourceMaterializationSourceRefV3, ids []string) (map[string]PartnerRendition, error) {
	credential, err := s.captureRealmSourceMaterializationCredential(ctx, accountID)
	if err != nil {
		return nil, err
	}
	source, err := realmSourceMaterializationSourceRefJSON(ref)
	if err != nil {
		return nil, err
	}
	result := make(map[string]PartnerRendition, len(ids))
	for batch := range slices.Chunk(ids, 16) {
		response, err := s.doRealmSourceMaterializationStream(ctx, credential, realmv1.PartnerMediaControllerReadOperation,
			realmv1.PartnerMediaRequestDto{SourceRef: source, ResourceIds: batch}, 2<<20, true, false)
		if err != nil {
			return nil, err
		}
		rows, err := readPartnerRenditions(response, batch)
		if err != nil {
			return nil, err
		}
		for id, item := range rows {
			result[id] = item
		}
	}
	if err := s.RevalidateRealmSourceMaterializationAccount(ctx, credential.lease); err != nil {
		return nil, err
	}
	return result, nil
}

func readPartnerRenditions(response RealmSourceMaterializationHTTPResponse, ids []string) (map[string]PartnerRendition, error) {
	defer response.Body.Close()
	var rows []struct {
		ID          string          `json:"resourceId"`
		ExternalURL string          `json:"externalUrl"`
		Delivery    json.RawMessage `json:"delivery"`
	}
	raw, err := io.ReadAll(response.Body)
	if err != nil || jsonstrict.RejectDuplicateKeys(raw) != nil || json.Unmarshal(raw, &rows) != nil || rows == nil || len(rows) > len(ids) {
		return nil, fmt.Errorf("invalid partner media response")
	}
	result := make(map[string]PartnerRendition, len(rows))
	for _, row := range rows {
		_, duplicate := result[row.ID]
		if !slices.Contains(ids, row.ID) || duplicate {
			return nil, fmt.Errorf("unexpected partner media identity")
		}
		d, err := realmmedia.Decode(row.Delivery)
		if err != nil || (d == nil) == (row.ExternalURL == "") || d != nil && (d.ResourceId != row.ID || d.OriginalUrl != "" || d.Video != nil) {
			return nil, fmt.Errorf("invalid partner rendition")
		}
		result[row.ID] = PartnerRendition{d, row.ExternalURL}
	}
	return result, nil
}

type PartnerAsset struct {
	ID, Kind, Label, ExternalURL string
}
type PartnerFile struct {
	ID, Kind, Label, MIME string
	Body                  []byte
}

// Resolve immutable IDs while the source is being acquired, never during a turn.
func (s *Service) LoadPartnerMedia(ctx context.Context, accountID string, ref RealmSourceMaterializationSourceRefV3, assets []PartnerAsset) ([]PartnerFile, error) {
	var ids []string
	for _, a := range assets {
		if a.ExternalURL == "" {
			ids = append(ids, a.ID)
		}
	}
	resolved, err := s.PartnerRenditions(ctx, accountID, ref, ids)
	if err != nil {
		return nil, err
	}
	client := partnerHTTPClient()
	defer client.CloseIdleConnections()
	return fetchPartnerFiles(ctx, client, assets, resolved)
}

func fetchPartnerFiles(ctx context.Context, client *http.Client, assets []PartnerAsset, resolved map[string]PartnerRendition) ([]PartnerFile, error) {
	files := make([]PartnerFile, 0, len(assets))
	for _, a := range assets {
		link := a.ExternalURL
		if link == "" {
			item, ok := resolved[a.ID]
			if !ok {
				return nil, fmt.Errorf("missing partner rendition for %s", a.Kind)
			}
			link = item.ExternalURL
			if d := item.Delivery; d != nil {
				purpose, width := "detail", int32(480)
				switch a.Kind {
				case "avatar":
					purpose, width = "avatar", 160
				case "hero", "banner", "profileCover":
					purpose, width = "hero", 960
				case "voiceSample":
					link = d.PreviewUrl
				}
				if a.Kind != "voiceSample" {
					src := realmmedia.Image(d, purpose, width)
					if src == nil {
						return nil, fmt.Errorf("missing image rendition for %s", a.Kind)
					}
					link = *src
				}
			}
		}
		file, err := downloadPartnerFile(ctx, client, a, link)
		if err != nil {
			return nil, fmt.Errorf("download %s: %w", a.Kind, err)
		}
		files = append(files, file)
	}
	return files, nil
}

// Do not share the authenticated Realm transport, cookies or headers with an asset host.
func partnerHTTPClient() *http.Client {
	dialer := net.Dialer{Timeout: 15 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
		endpoint, err := netip.ParseAddrPort(address)
		if err != nil {
			return err
		}
		return mediacustody.ValidateRemoteHTTPSAddr(endpoint.Addr().Unmap())
	}}
	return &http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{DialContext: dialer.DialContext, ForceAttemptHTTP2: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func downloadPartnerFile(ctx context.Context, client *http.Client, asset PartnerAsset, link string) (PartnerFile, error) {
	kind := mediacustody.MediaKindImage
	if asset.Kind == "voiceSample" {
		kind = mediacustody.MediaKindAudio
	}
	if _, _, err := mediacustody.ValidateRemoteHTTPSURL(link, kind); err != nil {
		return PartnerFile{}, fmt.Errorf("invalid rendition location")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return PartnerFile{}, fmt.Errorf("invalid rendition location")
	}
	res, err := client.Do(req)
	if err != nil {
		return PartnerFile{}, fmt.Errorf("rendition request failed")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return PartnerFile{}, fmt.Errorf("rendition HTTP %d", res.StatusCode)
	}
	const limit = 8 << 20
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(body) == 0 || len(body) > limit {
		return PartnerFile{}, fmt.Errorf("invalid rendition length")
	}
	mime := mediacustody.NormalizeMIME(res.Header.Get("Content-Type"))
	if kind == mediacustody.MediaKindAudio {
		if mime != "audio/mpeg" {
			return PartnerFile{}, fmt.Errorf("expected audio preview")
		}
		if !completePartnerMP3(body) {
			return PartnerFile{}, fmt.Errorf("incomplete audio preview")
		}
	} else {
		if mime != "image/webp" && mime != "image/jpeg" && mime != "image/png" {
			return PartnerFile{}, fmt.Errorf("invalid image rendition type")
		}
		if _, _, _, err := mediacustody.SniffImageBytes(body, mime); err != nil {
			return PartnerFile{}, fmt.Errorf("decode partner image: %w", err)
		}
	}
	return PartnerFile{ID: asset.ID, Kind: asset.Kind, Label: asset.Label, MIME: mime, Body: body}, nil
}

// Realm emits Layer III previews at the source sample rate. Verify whole frames,
// including MPEG-2.5 (8, 11.025 and 12 kHz), independently of the playback engine.
func completePartnerMP3(data []byte) bool {
	if bytes.HasPrefix(data, []byte("ID3")) {
		if len(data) < 10 {
			return false
		}
		size := 0
		for _, b := range data[6:10] {
			if b > 127 {
				return false
			}
			size = size*128 + int(b)
		}
		if size > len(data)-10 {
			return false
		}
		data = data[10+size:]
	}
	frames := 0
	for len(data) > 0 {
		if len(data) == 128 && bytes.HasPrefix(data, []byte("TAG")) {
			break
		}
		if len(data) < 4 || data[0] != 0xff || data[1]&0xe6 != 0xe2 {
			return false
		}
		version, br, sr := (data[1]>>3)&3, data[2]>>4, (data[2]>>2)&3
		if version == 1 || br == 0 || br == 15 || sr == 3 {
			return false
		}
		hz := [...]int{44100, 48000, 32000}[sr]
		if version == 0 {
			hz /= 4
		} else if version == 2 {
			hz /= 2
		}
		rate := [...]int{0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160}[br]
		scale := 72000
		if version == 3 {
			rate = [...]int{0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320}[br]
			scale = 144000
		}
		size := scale*rate/hz + int((data[2]>>1)&1)
		if size > len(data) {
			return false
		}
		frames++
		data = data[size:]
	}
	return frames > 0
}
