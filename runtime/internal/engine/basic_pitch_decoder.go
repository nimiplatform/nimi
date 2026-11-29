// Copyright 2022 Spotify AB. Licensed under the Apache License, Version 2.0.
// See runtime/internal/engine/assets/basic_pitch_LICENSE and basic_pitch_NOTICE.
// Adapted by Nimi from spotify/basic-pitch v0.4.0, commit
// 9991303bba609a3b93089d13ec80d1d495083596, basic_pitch/note_creation.py.
// Changes: ported to pure Go for native ONNX Runtime execution; retain only
// note decoding; guard the upstream zero-difference normalization denominator.
// The native note-time correction and all decoding defaults remain unchanged.

// @nimi-authority: rule.nimi.runtime.ai-provider.basic-pitch-onnx-note-events
package engine

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
)

const (
	basicPitchFFTHop          = 256
	basicPitchSampleRate      = 22050
	basicPitchWindowSamples   = 43844
	basicPitchAnnotNFrames    = 172
	basicPitchOverlapFrames   = 30
	basicPitchMIDIOffset      = 21
	basicPitchNumFreqBins     = 88
	basicPitchContourBins     = 264
	basicPitchMaxFreqIdx      = 87
	basicPitchMaxEvents       = 100000
	basicPitchMaxOutputBytes  = 16 * 1024 * 1024
	basicPitchOnsetThresh     = 0.5
	basicPitchFrameThresh     = 0.3
	basicPitchEnergyTolerance = 11
)

type basicPitchRawNote struct {
	StartFrame int
	EndFrame   int
	PitchMIDI  int
	Amplitude  float64
}

type basicPitchNativeNote struct {
	Start float64 `json:"start"`
	End   float64 `json:"end"`
	Pitch int     `json:"pitch"`
}

type basicPitchNativePayload struct {
	Version int                    `json:"version"`
	Notes   []basicPitchNativeNote `json:"notes"`
}

func basicPitchMinNoteLenFrames() int {
	return int(math.RoundToEven(127.7 / 1000.0 * float64(basicPitchSampleRate) / float64(basicPitchFFTHop)))
}

func basicPitchHZToMIDI(hz float64) float64 {
	return 12.0*(math.Log2(hz)-math.Log2(440.0)) + 69.0
}

// basicPitchGetInferredOnsets matches get_infered_onsets in basic_pitch_decoder.py.
func basicPitchGetInferredOnsets(onsets [][]float64, frames [][]float64, nDiff int) [][]float64 {
	nFrames := len(frames)
	if nFrames == 0 {
		return nil
	}
	nFreqs := len(frames[0])

	frameDiff := make([][]float64, nFrames)
	maxDiff := 0.0
	for t := 0; t < nFrames; t++ {
		row := make([]float64, nFreqs)
		if t >= nDiff {
			for f := 0; f < nFreqs; f++ {
				minVal := math.Inf(1)
				for n := 1; n <= nDiff; n++ {
					diff := frames[t][f] - frames[t-n][f]
					if diff < minVal {
						minVal = diff
					}
				}
				if minVal < 0 {
					minVal = 0
				}
				row[f] = minVal
				if minVal > maxDiff {
					maxDiff = minVal
				}
			}
		}
		frameDiff[t] = row
	}

	maxOnset := math.Inf(-1)
	for t := 0; t < nFrames; t++ {
		for f := 0; f < nFreqs; f++ {
			if onsets[t][f] > maxOnset {
				maxOnset = onsets[t][f]
			}
		}
	}

	out := make([][]float64, nFrames)
	for t := 0; t < nFrames; t++ {
		row := make([]float64, nFreqs)
		for f := 0; f < nFreqs; f++ {
			scaled := 0.0
			if maxDiff > 0 {
				scaled = maxOnset * frameDiff[t][f] / maxDiff
			}
			if onsets[t][f] >= scaled {
				row[f] = onsets[t][f]
			} else {
				row[f] = scaled
			}
		}
		out[t] = row
	}
	return out
}

// basicPitchConstrainFrequency zeroes activations outside [minFreq, maxFreq] in place.
func basicPitchConstrainFrequency(onsets, frames [][]float64, maxFreq, minFreq *float64) {
	if len(onsets) == 0 {
		return
	}
	nFreqs := len(onsets[0])
	if maxFreq != nil {
		idx := int(math.RoundToEven(basicPitchHZToMIDI(*maxFreq) - basicPitchMIDIOffset))
		if idx < 0 {
			idx = 0
		}
		if idx < nFreqs {
			for t := range onsets {
				for f := idx; f < nFreqs; f++ {
					onsets[t][f] = 0
					frames[t][f] = 0
				}
			}
		}
	}
	if minFreq != nil {
		idx := int(math.RoundToEven(basicPitchHZToMIDI(*minFreq) - basicPitchMIDIOffset))
		if idx > nFreqs {
			idx = nFreqs
		}
		if idx > 0 {
			for t := range onsets {
				for f := 0; f < idx; f++ {
					onsets[t][f] = 0
					frames[t][f] = 0
				}
			}
		}
	}
}

// basicPitchArgRelMaxAxis0 matches scipy.signal.argrelmax(matrix, axis=0) with
// default order=1, mode='clip'. Boundary rows (t=0 and t=nFrames-1) clip onto
// themselves so strict greater-than is always false at boundaries.
func basicPitchArgRelMaxAxis0(matrix [][]float64) [][2]int {
	nFrames := len(matrix)
	if nFrames < 3 {
		return nil
	}
	nFreqs := len(matrix[0])
	var peaks [][2]int
	for t := 1; t < nFrames-1; t++ {
		prev := matrix[t-1]
		curr := matrix[t]
		next := matrix[t+1]
		for f := 0; f < nFreqs; f++ {
			v := curr[f]
			if v > prev[f] && v > next[f] {
				peaks = append(peaks, [2]int{t, f})
			}
		}
	}
	return peaks
}

// basicPitchModelFramesToTime matches model_frames_to_time in basic_pitch_decoder.py.
func basicPitchModelFramesToTime(nFrames int) []float64 {
	times := make([]float64, nFrames)
	windowOffset := (float64(basicPitchFFTHop)/float64(basicPitchSampleRate))*
		(float64(basicPitchAnnotNFrames)-(float64(basicPitchWindowSamples)/float64(basicPitchFFTHop))) +
		0.0018
	for i := 0; i < nFrames; i++ {
		originalTime := float64(i*basicPitchFFTHop) / float64(basicPitchSampleRate)
		windowNumber := math.Floor(float64(i) / float64(basicPitchAnnotNFrames))
		times[i] = originalTime - (windowOffset * windowNumber)
	}
	return times
}

// basicPitchOutputToNotesPolyphonic faithfully ports output_to_notes_polyphonic
// from basic_pitch_decoder.py, including reverse row-major onset traversal and
// the Melodia trick.
func basicPitchOutputToNotesPolyphonic(
	framesIn [][]float32,
	onsetsIn [][]float32,
	onsetThresh float64,
	frameThresh float64,
	minNoteLen int,
	inferOnsets bool,
	maxFreq *float64,
	minFreq *float64,
	melodiaTrick bool,
	energyTol int,
) []basicPitchRawNote {
	nFrames := len(framesIn)
	if nFrames == 0 || len(onsetsIn) != nFrames {
		return nil
	}
	nFreqs := len(framesIn[0])
	if nFreqs == 0 {
		return nil
	}

	frames := make([][]float64, nFrames)
	onsets := make([][]float64, nFrames)
	for t := 0; t < nFrames; t++ {
		fRow := make([]float64, nFreqs)
		oRow := make([]float64, nFreqs)
		for f := 0; f < nFreqs; f++ {
			fRow[f] = float64(framesIn[t][f])
			oRow[f] = float64(onsetsIn[t][f])
		}
		frames[t] = fRow
		onsets[t] = oRow
	}

	basicPitchConstrainFrequency(onsets, frames, maxFreq, minFreq)
	if inferOnsets {
		onsets = basicPitchGetInferredOnsets(onsets, frames, 2)
	}

	peaks := basicPitchArgRelMaxAxis0(onsets)
	var onsetCandidates [][2]int
	for _, peak := range peaks {
		if onsets[peak[0]][peak[1]] >= onsetThresh {
			onsetCandidates = append(onsetCandidates, peak)
		}
	}

	remainingEnergy := make([][]float64, nFrames)
	for t := 0; t < nFrames; t++ {
		row := make([]float64, nFreqs)
		copy(row, frames[t])
		remainingEnergy[t] = row
	}

	maxFreqIdx := nFreqs - 1
	if maxFreqIdx > basicPitchMaxFreqIdx {
		maxFreqIdx = basicPitchMaxFreqIdx
	}

	var noteEvents []basicPitchRawNote

	// Traverse in reverse row-major order (matching onset_idx[::-1] in NumPy).
	for idx := len(onsetCandidates) - 1; idx >= 0; idx-- {
		noteStartIdx := onsetCandidates[idx][0]
		freqIdx := onsetCandidates[idx][1]
		if noteStartIdx >= nFrames-1 {
			continue
		}

		i := noteStartIdx + 1
		k := 0
		for i < nFrames-1 && k < energyTol {
			if remainingEnergy[i][freqIdx] < frameThresh {
				k++
			} else {
				k = 0
			}
			i++
		}
		i -= k

		if i-noteStartIdx <= minNoteLen {
			continue
		}

		for t := noteStartIdx; t < i; t++ {
			remainingEnergy[t][freqIdx] = 0
			if freqIdx < maxFreqIdx {
				remainingEnergy[t][freqIdx+1] = 0
			}
			if freqIdx > 0 {
				remainingEnergy[t][freqIdx-1] = 0
			}
		}

		amplitude := meanColumnSlice(frames, noteStartIdx, i, freqIdx)
		noteEvents = append(noteEvents, basicPitchRawNote{
			StartFrame: noteStartIdx,
			EndFrame:   i,
			PitchMIDI:  freqIdx + basicPitchMIDIOffset,
			Amplitude:  amplitude,
		})
	}

	if melodiaTrick {
		for {
			iMid, freqIdx, maxEnergy := argMaxMatrix(remainingEnergy)
			if maxEnergy <= frameThresh {
				break
			}
			remainingEnergy[iMid][freqIdx] = 0

			// Forward pass.
			i := iMid + 1
			k := 0
			for i < nFrames-1 && k < energyTol {
				if remainingEnergy[i][freqIdx] < frameThresh {
					k++
				} else {
					k = 0
				}
				remainingEnergy[i][freqIdx] = 0
				if freqIdx < maxFreqIdx {
					remainingEnergy[i][freqIdx+1] = 0
				}
				if freqIdx > 0 {
					remainingEnergy[i][freqIdx-1] = 0
				}
				i++
			}
			iEnd := i - 1 - k

			// Backward pass.
			i = iMid - 1
			k = 0
			for i > 0 && k < energyTol {
				if remainingEnergy[i][freqIdx] < frameThresh {
					k++
				} else {
					k = 0
				}
				remainingEnergy[i][freqIdx] = 0
				if freqIdx < maxFreqIdx {
					remainingEnergy[i][freqIdx+1] = 0
				}
				if freqIdx > 0 {
					remainingEnergy[i][freqIdx-1] = 0
				}
				i--
			}
			iStart := i + 1 + k

			if iStart < 0 || iEnd >= nFrames || iEnd-iStart <= minNoteLen {
				continue
			}

			amplitude := meanColumnSlice(frames, iStart, iEnd, freqIdx)
			noteEvents = append(noteEvents, basicPitchRawNote{
				StartFrame: iStart,
				EndFrame:   iEnd,
				PitchMIDI:  freqIdx + basicPitchMIDIOffset,
				Amplitude:  amplitude,
			})
		}
	}

	return noteEvents
}

func meanColumnSlice(matrix [][]float64, start, end, col int) float64 {
	if end <= start {
		return 0
	}
	sum := 0.0
	for t := start; t < end; t++ {
		sum += matrix[t][col]
	}
	return sum / float64(end-start)
}

func argMaxMatrix(matrix [][]float64) (int, int, float64) {
	bestT, bestF := 0, 0
	bestVal := math.Inf(-1)
	for t, row := range matrix {
		for f, v := range row {
			if v > bestVal {
				bestVal = v
				bestT = t
				bestF = f
			}
		}
	}
	return bestT, bestF, bestVal
}

func basicPitchDecodeNotesJSON(noteRows, onsetRows [][]float32, nFrames int) ([]byte, error) {
	if nFrames < 2 {
		return []byte(`{"version":1,"notes":[]}`), nil
	}
	if len(noteRows) < nFrames || len(onsetRows) < nFrames {
		return nil, fmt.Errorf("Basic Pitch decoded frame count %d/%d is shorter than expected %d", len(noteRows), len(onsetRows), nFrames)
	}
	raw := basicPitchOutputToNotesPolyphonic(
		noteRows[:nFrames],
		onsetRows[:nFrames],
		basicPitchOnsetThresh,
		basicPitchFrameThresh,
		basicPitchMinNoteLenFrames(),
		true,
		nil,
		nil,
		true,
		basicPitchEnergyTolerance,
	)
	if len(raw) > basicPitchMaxEvents {
		return nil, fmt.Errorf("Basic Pitch native note count %d exceeds bound %d", len(raw), basicPitchMaxEvents)
	}
	times := basicPitchModelFramesToTime(nFrames)
	notes := make([]basicPitchNativeNote, len(raw))
	for i, n := range raw {
		if n.StartFrame < 0 || n.StartFrame >= len(times) || n.EndFrame < 0 || n.EndFrame >= len(times) {
			return nil, fmt.Errorf("Basic Pitch decoded note frame bounds [%d,%d) exceed %d", n.StartFrame, n.EndFrame, len(times))
		}
		notes[i] = basicPitchNativeNote{
			Start: times[n.StartFrame],
			End:   times[n.EndFrame],
			Pitch: n.PitchMIDI,
		}
	}
	sort.Slice(notes, func(i, j int) bool {
		if notes[i].Start != notes[j].Start {
			return notes[i].Start < notes[j].Start
		}
		if notes[i].End != notes[j].End {
			return notes[i].End < notes[j].End
		}
		return notes[i].Pitch < notes[j].Pitch
	})
	payload, err := json.Marshal(basicPitchNativePayload{Version: 1, Notes: notes})
	if err != nil {
		return nil, fmt.Errorf("marshal Basic Pitch native notes: %w", err)
	}
	if len(payload) > basicPitchMaxOutputBytes {
		return nil, fmt.Errorf("Basic Pitch native note output %d exceeds bound %d", len(payload), basicPitchMaxOutputBytes)
	}
	return payload, nil
}
