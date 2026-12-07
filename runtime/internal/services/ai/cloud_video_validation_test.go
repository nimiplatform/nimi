package ai

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

func TestValidateCloudVideoSpecAgainstSurface(t *testing.T) {
	surface := nimillm.WireSurface{
		SupportedInputRoles: map[mediacustody.Role]nimillm.MediaRoleSurface{
			mediacustody.RoleFirstFrame: {Role: mediacustody.RoleFirstFrame, MaxItems: 1},
			mediacustody.RoleLastFrame:  {Role: mediacustody.RoleLastFrame, MaxItems: 1},
			mediacustody.RoleReference:  {Role: mediacustody.RoleReference, MaxItems: 4},
		},
		SupportedFields: map[string]bool{
			"duration_sec": true,
			"aspect_ratio": true,
			"resolution":   true,
		},
	}

	t.Run("accepts valid T2V request", func(t *testing.T) {
		err := validateCloudVideoSpecAgainstSurface(surface, &runtimev1.VideoGenerateScenarioSpec{
			Prompt: "A short cinematic sunrise.",
			Mode:   runtimev1.VideoMode_VIDEO_MODE_T2V,
			Options: &runtimev1.VideoGenerationOptions{
				DurationSeconds: testInt32(4),
				Ratio:       "16:9",
			},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
	})

	t.Run("rejects unsupported option field honestly", func(t *testing.T) {
		err := validateCloudVideoSpecAgainstSurface(surface, &runtimev1.VideoGenerateScenarioSpec{
			Prompt: "A short cinematic sunrise.",
			Mode:   runtimev1.VideoMode_VIDEO_MODE_T2V,
			Options: &runtimev1.VideoGenerationOptions{
				DurationSeconds: testInt32(4),
				Fps:         testInt32(24),
			},
		})
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Fatalf("expected AI_MEDIA_OPTION_UNSUPPORTED, got reason=%v ok=%v err=%v", reason, ok, err)
		}
	})

	t.Run("rejects unavailable return_last_frame", func(t *testing.T) {
		err := validateCloudVideoSpecAgainstSurface(surface, &runtimev1.VideoGenerateScenarioSpec{
			Prompt: "A short cinematic sunrise.",
			Mode:   runtimev1.VideoMode_VIDEO_MODE_T2V,
			Options: &runtimev1.VideoGenerationOptions{
				ReturnLastFrame: testBool(true),
			},
		})
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Fatalf("expected AI_MEDIA_OPTION_UNSUPPORTED, got reason=%v ok=%v err=%v", reason, ok, err)
		}
	})

	t.Run("rejects I2V_FIRST_FRAME missing first_frame role", func(t *testing.T) {
		err := validateCloudVideoSpecAgainstSurface(surface, &runtimev1.VideoGenerateScenarioSpec{
			Prompt: "Animate frame",
			Mode:   runtimev1.VideoMode_VIDEO_MODE_I2V_FIRST_FRAME,
		})
		if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
			t.Fatalf("expected AI_MEDIA_OPTION_UNSUPPORTED, got reason=%v ok=%v err=%v", reason, ok, err)
		}
	})

	t.Run("rejects zero or invalid duration_sec", func(t *testing.T) {
		for _, bad := range []int32{0, -2} {
			err := validateCloudVideoSpecAgainstSurface(surface, &runtimev1.VideoGenerateScenarioSpec{
				Prompt:  "Sunrise",
				Mode:    runtimev1.VideoMode_VIDEO_MODE_T2V,
				Options: &runtimev1.VideoGenerationOptions{DurationSeconds: testInt32(bad)},
			})
			if reason, ok := grpcerr.ExtractReasonCode(err); !ok || reason != runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED {
				t.Fatalf("duration=%d: expected AI_MEDIA_OPTION_UNSUPPORTED, got reason=%v err=%v", bad, reason, err)
			}
		}
	})
}
