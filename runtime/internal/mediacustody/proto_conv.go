package mediacustody

import (
	"fmt"
	"strconv"
	"strings"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
)

// ToProto converts Role to its canonical proto MediaInputRole enum.
func (r Role) ToProto() runtimev1.MediaInputRole {
	switch r {
	case RoleSource:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE
	case RoleReference:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE
	case RoleMask:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK
	case RoleMarkup:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MARKUP
	case RoleControl:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_CONTROL
	case RoleIdentity:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_IDENTITY
	case RolePerformance:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_PERFORMANCE
	case RoleFirstFrame:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME
	case RoleLastFrame:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_LAST_FRAME
	case RoleScore:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SCORE
	default:
		return runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_UNSPECIFIED
	}
}

// RoleFromProto converts a proto MediaInputRole to Role.
func RoleFromProto(role runtimev1.MediaInputRole) (Role, bool) {
	switch role {
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE:
		return RoleSource, true
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE:
		return RoleReference, true
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MASK:
		return RoleMask, true
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_MARKUP:
		return RoleMarkup, true
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_CONTROL:
		return RoleControl, true
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_IDENTITY:
		return RoleIdentity, true
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_PERFORMANCE:
		return RolePerformance, true
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_FIRST_FRAME:
		return RoleFirstFrame, true
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_LAST_FRAME:
		return RoleLastFrame, true
	case runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SCORE:
		return RoleScore, true
	default:
		return "", false
	}
}

// ToProto converts MediaKind to its canonical proto MediaKind enum.
func (k MediaKind) ToProto() runtimev1.MediaKind {
	switch k {
	case MediaKindImage:
		return runtimev1.MediaKind_MEDIA_KIND_IMAGE
	case MediaKindVideo:
		return runtimev1.MediaKind_MEDIA_KIND_VIDEO
	case MediaKindAudio:
		return runtimev1.MediaKind_MEDIA_KIND_AUDIO
	case MediaKindDocument:
		return runtimev1.MediaKind_MEDIA_KIND_DOCUMENT
	case MediaKindScore:
		return runtimev1.MediaKind_MEDIA_KIND_SCORE
	default:
		return runtimev1.MediaKind_MEDIA_KIND_UNSPECIFIED
	}
}

// MediaKindFromProto converts a proto MediaKind to MediaKind.
func MediaKindFromProto(kind runtimev1.MediaKind) (MediaKind, bool) {
	switch kind {
	case runtimev1.MediaKind_MEDIA_KIND_IMAGE:
		return MediaKindImage, true
	case runtimev1.MediaKind_MEDIA_KIND_VIDEO:
		return MediaKindVideo, true
	case runtimev1.MediaKind_MEDIA_KIND_AUDIO:
		return MediaKindAudio, true
	case runtimev1.MediaKind_MEDIA_KIND_DOCUMENT:
		return MediaKindDocument, true
	case runtimev1.MediaKind_MEDIA_KIND_SCORE:
		return MediaKindScore, true
	default:
		return "", false
	}
}

// CaptureInputsFromProto converts a slice of proto MediaInputItem messages into
// mediacustody.CaptureInput entries, rejecting nil items, missing roles, or
// missing refs at RejectionLayer=CustodyOrInput. Owned artifacts with
// MEDIA_KIND_UNSPECIFIED leave MediaKind empty so L1 mediacustody.Capture
// determines kind strictly from sniffed MIME; https_url inputs strictly require
// an explicit media_kind.
func CaptureInputsFromProto(items []*runtimev1.MediaInputItem) ([]CaptureInput, error) {
	if len(items) == 0 {
		return nil, nil
	}
	out := make([]CaptureInput, 0, len(items))
	for i, item := range items {
		if item == nil {
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer: aidiagnostic.CustodyOrInput,
					Field: fmt.Sprintf("inputs[%d]", i),
				},
				"media input item must not be nil",
			)
		}
		role, ok := RoleFromProto(item.GetRole())
		if !ok {
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer: aidiagnostic.CustodyOrInput,
					Field: fmt.Sprintf("inputs[%d].role", i),
				},
				"media input item role is required",
			)
		}
		ref := item.GetRef()
		if ref == nil {
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer: aidiagnostic.CustodyOrInput,
					Field: fmt.Sprintf("inputs[%d].ref", i),
				},
				"media input ref is required",
			)
		}
		kind, hasKind := MediaKindFromProto(item.GetMediaKind())
		if !hasKind {
			if strings.TrimSpace(ref.GetHttpsUrl()) != "" {
				return nil, aidiagnostic.New(
					codes.InvalidArgument,
					runtimev1.ReasonCode_AI_INPUT_INVALID,
					aidiagnostic.ExecutionDiagnostic{
						Layer: aidiagnostic.CustodyOrInput,
						Field: fmt.Sprintf("inputs[%d].media_kind", i),
					},
					"https_url media input requires explicit media_kind",
				)
			}
		}
		req := CaptureInput{
			Role:       role,
			MediaKind:  kind,
			ArtifactID: strings.TrimSpace(ref.GetArtifactId()),
			RemoteURL:  ref.GetHttpsUrl(),
		}
		attrs := make(map[string]string)
		if dn := strings.TrimSpace(ref.GetDisplayName()); dn != "" {
			attrs["display_name"] = dn
		}
		if a := item.GetAttributes(); a != nil {
			if a.GetControlType() != runtimev1.ImageControlType_IMAGE_CONTROL_TYPE_UNSPECIFIED {
				attrs["control_type"] = strings.TrimPrefix(strings.ToLower(a.GetControlType().String()), "image_control_type_")
			}
			if a.Strength != nil {
				attrs["strength"] = strconv.FormatFloat(float64(a.GetStrength()), 'f', -1, 32)
			}
			if r := a.GetAudioRange(); r != nil {
				attrs["audio_start_frame"] = strconv.FormatUint(r.GetStartFrame(), 10)
				attrs["audio_end_frame"] = strconv.FormatUint(r.GetEndFrame(), 10)
			}
			if txt := a.GetTranscriptText(); txt != "" {
				attrs["transcript_text"] = txt
			}
			if a.GetWorldProjection() != runtimev1.WorldImageProjection_WORLD_IMAGE_PROJECTION_UNSPECIFIED {
				attrs["world_projection"] = strings.TrimPrefix(strings.ToLower(a.GetWorldProjection().String()), "world_image_projection_")
			}
			if a.AzimuthDegrees != nil {
				attrs["azimuth_degrees"] = strconv.FormatInt(int64(a.GetAzimuthDegrees()), 10)
			}
			if a.GetScoreFormat() != runtimev1.MusicScoreFormat_MUSIC_SCORE_FORMAT_UNSPECIFIED {
				attrs["score_format"] = strings.TrimPrefix(strings.ToLower(a.GetScoreFormat().String()), "music_score_format_")
			}
		}
		if len(attrs) > 0 {
			req.Attributes = attrs
		}
		out = append(out, req)
	}
	return out, nil
}
