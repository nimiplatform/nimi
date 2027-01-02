package runtimeagent

import (
	"context"
	"encoding/base64"
	"errors"
	"testing"

	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
)

type fixturePartnerMedia struct{ fail bool }

func (f fixturePartnerMedia) LoadPartnerMedia(_ context.Context, _ string, _ accountservice.RealmSourceMaterializationSourceRefV3, assets []accountservice.PartnerAsset) ([]accountservice.PartnerFile, error) {
	picture, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==")
	preview, _ := base64.StdEncoding.DecodeString("/+MYxAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVV/+MYxDsAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVV")
	var files []accountservice.PartnerFile
	for _, a := range assets {
		if f.fail && len(files) == len(assets)-1 {
			return nil, errors.New("download interrupted")
		}
		mime, body := "image/png", picture
		if a.Kind == "voiceSample" {
			mime, body = "audio/mpeg", preview
		}
		files = append(files, accountservice.PartnerFile{ID: a.ID, Kind: a.Kind, Label: a.Label, MIME: mime, Body: body})
	}
	return files, nil
}

func TestPartnerMediaRequiresCompleteDownloadAndAtomicRetry(t *testing.T) {
	for _, kind := range []string{"world-character", "persona-character"} {
		t.Run(kind, func(t *testing.T) {
			svc, _, closeService := openRealmSourceMaterializationServiceTest(t, kind)
			defer closeService()
			svc.SetPartnerMediaReader(fixturePartnerMedia{fail: true})
			ctx, req := realmSourceMaterializationServiceTestRequest(t, kind, "media-fail")
			res, err := svc.MaterializeRealmSource(ctx, req)
			if err != nil || res.GetLocalAgentRef() != "" || res.GetReasonCode() == 0 {
				t.Fatalf("expected an explicit media failure without an instance: %v, %v", res, err)
			}
			assertRealmSourceMaterializationGlobalProductRows(t, svc, 0, 0)
			var count int
			if err := svc.backend.DB().QueryRow("SELECT count(*) FROM runtime_partner_media").Scan(&count); err != nil || count != 0 {
				t.Fatalf("retained partial files: %d %v", count, err)
			}
			svc.SetPartnerMediaReader(fixturePartnerMedia{})
			ctx, req = realmSourceMaterializationServiceTestRequest(t, kind, "media-retry")
			res, err = svc.MaterializeRealmSource(ctx, req)
			assertRealmSourceMaterializationSuccess(t, res, err, kind)
			svc.SetPartnerMediaReader(nil)
			entry, err := svc.agentByID(res.GetLocalAgentRef())
			if err != nil {
				t.Fatal(err)
			}
			profile, err := svc.capturedPartnerProfile(ctx, entry.Agent)
			if err != nil || profile == nil || len(profile.Media) == 0 || profile.WorldName == "" {
				t.Fatalf("offline profile unavailable: %v", err)
			}
			assertRealmSourceMaterializationGlobalProductRows(t, svc, 1, 1)
		})
	}
}

func TestNewPartnerIncludesExternalFilesButUpgradeOnlyUsesOriginalIDs(t *testing.T) {
	url := "https://media.example/portrait"
	purpose := "portrait"
	external := []realmSourceCompilerProfileAssetRefV3{{RefID: "portrait", Kind: "IMAGE", Purpose: &purpose, URI: &url}}
	var profile realmSourceCompilerProfileV3
	profile.Assets.ResourceRefs = []realmSourceCompilerProfileAssetRefV3{{RefID: "original", Kind: "avatar"}}
	profile.Assets.ExternalRefs = &external
	world := realmSourceCompilerWorldCoreV3{}
	if all := partnerAssets(profile, world, true); len(all) != 2 || all[1].Kind != "portrait" || all[1].ExternalURL != url {
		t.Fatalf("missing image at creation: %v", all)
	}
	if old := partnerAssets(profile, world, false); len(old) != 1 || old[0].ID != "original" {
		t.Fatalf("upgrade substituted current URL: %v", old)
	}
}
