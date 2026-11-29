package capabilitydriver

import (
	"encoding/hex"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
)

// @nimi-authority: rule.nimi.runtime.local-compute.media-codec-dependency
// @nimi-authority: rule.nimi.runtime.local-compute.r100

const (
	MediaCodecDependencyFamily = "native-tool.media-codec"
	MediaCodecDependencyID     = "ffmpeg.codec"
	MediaCodecConsumerScope    = "media-codec"
)

// MediaCodecInvocationPlan captures the exact immutable managed ffmpeg/ffprobe
// tool binaries and SHA-256 digests admitted at Job capture so execution never
// rereads live mutable selected-source state.
type MediaCodecInvocationPlan struct {
	SelectedSourceRecordID string `json:"selected_source_record_id"`
	CanonicalRoot          string `json:"canonical_root"`
	Version                string `json:"version"`
	FFmpegPath             string `json:"ffmpeg_path"`
	FFprobePath            string `json:"ffprobe_path"`
	FFmpegSHA256           string `json:"ffmpeg_sha256"`
	FFprobeSHA256          string `json:"ffprobe_sha256"`
}

// Clone returns a deep copy of the captured media-codec plan.
func (p *MediaCodecInvocationPlan) Clone() *MediaCodecInvocationPlan {
	if p == nil {
		return nil
	}
	copied := *p
	return &copied
}

// CaptureMediaCodecInvocationPlan extracts and validates the unique captured
// native-tool.media-codec dependency source into a typed MediaCodecInvocationPlan.
func CaptureMediaCodecInvocationPlan(sources []InvocationExactDependencySource) (*MediaCodecInvocationPlan, InvocationExactDependencySource, error) {
	var matched *InvocationExactDependencySource
	for i := range sources {
		source := &sources[i]
		if source.DependencyFamily == MediaCodecDependencyFamily &&
			source.DependencyID == MediaCodecDependencyID &&
			source.ConsumerScope == MediaCodecConsumerScope {
			if matched != nil {
				return nil, InvocationExactDependencySource{}, fmt.Errorf("media codec dependency capture is ambiguous")
			}
			matched = source
		}
	}
	if matched == nil {
		return nil, InvocationExactDependencySource{}, fmt.Errorf("requires a verified managed media codec tool")
	}
	root := strings.TrimSpace(matched.CanonicalRoot)
	if !filepath.IsAbs(root) || filepath.Clean(root) != root {
		return nil, InvocationExactDependencySource{}, fmt.Errorf("captured media codec root is invalid")
	}
	recordID := strings.TrimSpace(matched.SelectedSourceRecordID)
	version := strings.TrimSpace(matched.Version)
	if recordID == "" || version == "" {
		return nil, InvocationExactDependencySource{}, fmt.Errorf("captured media codec identity is incomplete")
	}
	ffmpegRel, ffprobeRel, ffmpegHash, ffprobeHash, err := extractMediaCodecBinaryHashes(matched.Hashes)
	if err != nil {
		return nil, InvocationExactDependencySource{}, err
	}
	ffmpegPath := filepath.Join(root, filepath.FromSlash(ffmpegRel))
	ffprobePath := filepath.Join(root, filepath.FromSlash(ffprobeRel))
	if len(matched.VerifiedArtifacts) > 0 {
		if !containsMediaCodecArtifactPath(matched.VerifiedArtifacts, ffmpegPath) ||
			!containsMediaCodecArtifactPath(matched.VerifiedArtifacts, ffprobePath) {
			return nil, InvocationExactDependencySource{}, fmt.Errorf("captured media codec verified artifacts do not match captured binaries")
		}
	}
	plan := &MediaCodecInvocationPlan{
		SelectedSourceRecordID: recordID,
		CanonicalRoot:          root,
		Version:                version,
		FFmpegPath:             ffmpegPath,
		FFprobePath:            ffprobePath,
		FFmpegSHA256:           ffmpegHash,
		FFprobeSHA256:          ffprobeHash,
	}
	if err := ValidateMediaCodecInvocationPlan(plan); err != nil {
		return nil, InvocationExactDependencySource{}, err
	}
	return plan, cloneInvocationExactDependencySources([]InvocationExactDependencySource{*matched})[0], nil
}

// ValidateMediaCodecInvocationPlan verifies that a captured media-codec plan
// carries canonical absolute binary paths under CanonicalRoot/bin and valid
// 64-character lowercase hexadecimal SHA-256 digests.
func ValidateMediaCodecInvocationPlan(plan *MediaCodecInvocationPlan) error {
	if plan == nil {
		return fmt.Errorf("captured media codec plan is missing")
	}
	if strings.TrimSpace(plan.SelectedSourceRecordID) == "" || strings.TrimSpace(plan.Version) == "" {
		return fmt.Errorf("captured media codec plan identity is incomplete")
	}
	root := plan.CanonicalRoot
	if root == "" || !filepath.IsAbs(root) || filepath.Clean(root) != root {
		return fmt.Errorf("captured media codec canonical root is invalid")
	}
	if !isCanonicalSHA256Hex(plan.FFmpegSHA256) || !isCanonicalSHA256Hex(plan.FFprobeSHA256) {
		return fmt.Errorf("captured media codec SHA-256 digests are invalid")
	}
	winFFmpeg := filepath.Join(root, "bin", "ffmpeg.exe")
	winFFprobe := filepath.Join(root, "bin", "ffprobe.exe")
	unixFFmpeg := filepath.Join(root, "bin", "ffmpeg")
	unixFFprobe := filepath.Join(root, "bin", "ffprobe")
	matchesWin := plan.FFmpegPath == winFFmpeg && plan.FFprobePath == winFFprobe
	matchesUnix := plan.FFmpegPath == unixFFmpeg && plan.FFprobePath == unixFFprobe
	if !matchesWin && !matchesUnix {
		return fmt.Errorf("captured media codec executable paths do not match canonical bin layout")
	}
	return nil
}

func extractMediaCodecBinaryHashes(hashes map[string]string) (ffmpegRel, ffprobeRel, ffmpegSHA, ffprobeSHA string, err error) {
	winFFmpeg, hasWinFFmpeg := hashes["bin/ffmpeg.exe"]
	winFFprobe, hasWinFFprobe := hashes["bin/ffprobe.exe"]
	unixFFmpeg, hasUnixFFmpeg := hashes["bin/ffmpeg"]
	unixFFprobe, hasUnixFFprobe := hashes["bin/ffprobe"]

	hasWin := hasWinFFmpeg || hasWinFFprobe
	hasUnix := hasUnixFFmpeg || hasUnixFFprobe
	if hasWin && hasUnix {
		return "", "", "", "", fmt.Errorf("captured media codec hashes mix Windows and Unix binary keys")
	}
	switch {
	case hasWinFFmpeg && hasWinFFprobe:
		ffmpegRel, ffprobeRel = "bin/ffmpeg.exe", "bin/ffprobe.exe"
		ffmpegSHA = strings.ToLower(strings.TrimSpace(winFFmpeg))
		ffprobeSHA = strings.ToLower(strings.TrimSpace(winFFprobe))
	case hasUnixFFmpeg && hasUnixFFprobe:
		ffmpegRel, ffprobeRel = "bin/ffmpeg", "bin/ffprobe"
		ffmpegSHA = strings.ToLower(strings.TrimSpace(unixFFmpeg))
		ffprobeSHA = strings.ToLower(strings.TrimSpace(unixFFprobe))
	default:
		return "", "", "", "", fmt.Errorf("captured media codec requires verified ffmpeg and ffprobe SHA-256 digests")
	}
	if !isCanonicalSHA256Hex(ffmpegSHA) || !isCanonicalSHA256Hex(ffprobeSHA) {
		return "", "", "", "", fmt.Errorf("captured media codec SHA-256 digests are invalid")
	}
	return ffmpegRel, ffprobeRel, ffmpegSHA, ffprobeSHA, nil
}

func isCanonicalSHA256Hex(value string) bool {
	if len(value) != 64 || value != strings.ToLower(value) {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func containsMediaCodecArtifactPath(artifacts []string, target string) bool {
	cleanTarget := filepath.Clean(target)
	for _, artifact := range artifacts {
		cleanArtifact := filepath.Clean(strings.TrimSpace(artifact))
		if runtime.GOOS == "windows" {
			if strings.EqualFold(cleanArtifact, cleanTarget) {
				return true
			}
		} else if cleanArtifact == cleanTarget {
			return true
		}
	}
	return false
}
