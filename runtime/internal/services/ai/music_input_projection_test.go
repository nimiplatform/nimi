package ai

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"testing"
)

func TestSelectedMusicResourceProjectsExactTypedMusicCapabilities(t *testing.T) {
	registry := capabilitydriver.NewProductionRegistry()
	svc := &Service{capabilityDrivers: registry}

	yue2Option := localexecution.LoadoutOption{
		CapabilityContract: "music.generate",
		RecipeID:           capabilitydriver.YuE2RecipeID,
		Implementation: (&capabilitydriver.Identity{
			ImplementationID: capabilitydriver.YuE2ImplementationID,
			DriverID:         capabilitydriver.YuE2DriverID,
			DriverDialect:    capabilitydriver.YuE2DriverDialect,
		}).Proto(),
	}
	yue2Proj := svc.projectLocalResourceProjection(yue2Option)
	if yue2Proj == nil || yue2Proj.GetCapabilityProfile() == nil || yue2Proj.GetCapabilityProfile().GetMusic() == nil {
		t.Fatalf("YuE2 local resource projection missing typed MusicCapabilityProfile: %+v", yue2Proj)
	}
	yue2Music := yue2Proj.GetCapabilityProfile().GetMusic()
	if yue2Music.GetLyricsMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_REQUIRED || !yue2Music.GetSupportsGeneratedScore() || yue2Music.GetScoreMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_OPTIONAL || yue2Music.GetSupportsInstrumental() || len(yue2Music.GetScoreFormats()) != 1 || yue2Music.GetScoreFormats()[0] != runtimev1.MusicScoreFormat_MUSIC_SCORE_FORMAT_ABC {
		t.Fatalf("YuE2 typed MusicCapabilityProfile mismatch: %+v", yue2Music)
	}

	music3Option := localexecution.LoadoutOption{
		CapabilityContract: "music.generate",
		RecipeID:           capabilitydriver.MiniMaxMusic3RecipeID,
		Implementation: (&capabilitydriver.Identity{
			ImplementationID: capabilitydriver.MiniMaxMusic3ImplementationID,
			DriverID:         capabilitydriver.MiniMaxMusic3DriverID,
			DriverDialect:    capabilitydriver.MiniMaxMusic3DriverDialect,
		}).Proto(),
	}
	music3Proj := svc.projectLocalResourceProjection(music3Option)
	if music3Proj == nil || music3Proj.GetCapabilityProfile() == nil || music3Proj.GetCapabilityProfile().GetMusic() == nil {
		t.Fatalf("Music3 local resource projection missing typed MusicCapabilityProfile: %+v", music3Proj)
	}
	music3Music := music3Proj.GetCapabilityProfile().GetMusic()
	if music3Music.GetMaxDurationSeconds() != 180 || music3Music.GetScoreMode() != runtimev1.CapabilityFieldMode_CAPABILITY_FIELD_MODE_UNSUPPORTED || music3Music.GetSupportsGeneratedScore() {
		t.Fatalf("Music3 inherited another model's music capabilities: %+v", music3Music)
	}

	unknownOption := localexecution.LoadoutOption{
		CapabilityContract: "music.generate",
		Implementation: (&capabilitydriver.Identity{
			ImplementationID: capabilitydriver.MiniMaxMusic3ImplementationID,
			DriverID:         capabilitydriver.MiniMaxMusic3DriverID,
			DriverDialect:    "unknown",
		}).Proto(),
	}
	if proj := svc.projectLocalResourceProjection(unknownOption); proj != nil && proj.GetCapabilityProfile().GetMusic() != nil {
		t.Fatalf("unknown dialect invented music capabilities: %+v", proj)
	}
	speechOption := localexecution.LoadoutOption{
		CapabilityContract: "audio.synthesize",
		Implementation:     &runtimev1.CapabilityImplementationIdentity{},
	}
	if proj := svc.projectLocalResourceProjection(speechOption); proj != nil && proj.GetCapabilityProfile().GetMusic() != nil {
		t.Fatalf("music capabilities leaked into speech: %+v", proj)
	}
}
