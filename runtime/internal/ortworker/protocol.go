// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package ortworker

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
)

const (
	opProbe    = "probe"
	opLoad     = "load"
	opRun      = "run"
	opUnload   = "unload"
	opShutdown = "shutdown"
)

type wireTensorMeta struct {
	Name       string      `json:"name"`
	DType      TensorDType `json:"dtype"`
	Shape      []int64     `json:"shape"`
	ByteLength int64       `json:"byte_length"`
}

type wireRequest struct {
	Op          string           `json:"op"`
	Load        *LoadRequest     `json:"load,omitempty"`
	Inputs      []wireTensorMeta `json:"inputs,omitempty"`
	OutputNames []string         `json:"output_names,omitempty"`
}

type wireResponse struct {
	OK      bool             `json:"ok"`
	Error   *WorkerError     `json:"error,omitempty"`
	Probe   *ProbeResult     `json:"probe,omitempty"`
	Load    *LoadResult      `json:"load,omitempty"`
	Outputs []wireTensorMeta `json:"outputs,omitempty"`
}

func writeFramedMessage(w io.Writer, header any, tensors []TensorValue) error {
	headerBytes, err := json.Marshal(header)
	if err != nil {
		return fmt.Errorf("marshal ort frame header: %w", err)
	}
	if len(headerBytes) == 0 || len(headerBytes) > MaxFrameHeaderBytes {
		return fmt.Errorf("ort frame header size %d exceeds bound %d", len(headerBytes), MaxFrameHeaderBytes)
	}
	var totalPayload int64
	for _, tensor := range tensors {
		totalPayload += int64(len(tensor.Data))
		if totalPayload > MaxFramePayloadBytes {
			return fmt.Errorf("ort frame payload exceeds bound %d", MaxFramePayloadBytes)
		}
	}
	var lenPrefix [4]byte
	binary.LittleEndian.PutUint32(lenPrefix[:], uint32(len(headerBytes)))
	if _, err := w.Write(lenPrefix[:]); err != nil {
		return fmt.Errorf("write ort frame length: %w", err)
	}
	if _, err := w.Write(headerBytes); err != nil {
		return fmt.Errorf("write ort frame header: %w", err)
	}
	for _, tensor := range tensors {
		if len(tensor.Data) == 0 {
			continue
		}
		if _, err := w.Write(tensor.Data); err != nil {
			return fmt.Errorf("write ort frame tensor %q: %w", tensor.Name, err)
		}
	}
	return nil
}

func readFramedMessage(r io.Reader, headerOut any, tensorsMeta func() []wireTensorMeta) ([]TensorValue, error) {
	var lenPrefix [4]byte
	if _, err := io.ReadFull(r, lenPrefix[:]); err != nil {
		return nil, err
	}
	headerLen := binary.LittleEndian.Uint32(lenPrefix[:])
	if headerLen == 0 || headerLen > MaxFrameHeaderBytes {
		return nil, fmt.Errorf("ort frame header length %d outside 1..%d", headerLen, MaxFrameHeaderBytes)
	}
	headerBuf := make([]byte, headerLen)
	if _, err := io.ReadFull(r, headerBuf); err != nil {
		return nil, fmt.Errorf("read ort frame header: %w", err)
	}
	dec := json.NewDecoder(bytes.NewReader(headerBuf))
	dec.DisallowUnknownFields()
	if err := dec.Decode(headerOut); err != nil {
		return nil, fmt.Errorf("decode ort frame header: %w", err)
	}
	if dec.More() {
		return nil, fmt.Errorf("ort frame header has trailing tokens")
	}

	metas := tensorsMeta()
	if len(metas) > MaxTensorCount {
		return nil, fmt.Errorf("ort frame tensor count %d exceeds limit %d", len(metas), MaxTensorCount)
	}
	var totalPayload int64
	for _, meta := range metas {
		expected, err := checkedTensorByteLength(meta.DType, meta.Shape)
		if err != nil {
			return nil, fmt.Errorf("ort frame tensor %q: %w", meta.Name, err)
		}
		if meta.ByteLength != expected {
			return nil, fmt.Errorf("ort frame tensor %q byte length %d does not match expected %d", meta.Name, meta.ByteLength, expected)
		}
		totalPayload += meta.ByteLength
		if totalPayload > MaxFramePayloadBytes {
			return nil, fmt.Errorf("ort frame payload %d exceeds bound %d", totalPayload, MaxFramePayloadBytes)
		}
	}
	if len(metas) == 0 {
		return nil, nil
	}
	values := make([]TensorValue, len(metas))
	for i, meta := range metas {
		data := make([]byte, int(meta.ByteLength))
		if len(data) > 0 {
			if _, err := io.ReadFull(r, data); err != nil {
				return nil, fmt.Errorf("read ort frame tensor %q: %w", meta.Name, err)
			}
		}
		values[i] = TensorValue{
			Name:  meta.Name,
			DType: meta.DType,
			Shape: append([]int64(nil), meta.Shape...),
			Data:  data,
		}
	}
	return values, nil
}

func tensorMetasFromValues(values []TensorValue) ([]wireTensorMeta, error) {
	if len(values) > MaxTensorCount {
		return nil, fmt.Errorf("tensor count %d exceeds limit %d", len(values), MaxTensorCount)
	}
	metas := make([]wireTensorMeta, len(values))
	for i, v := range values {
		expected, err := checkedTensorByteLength(v.DType, v.Shape)
		if err != nil {
			return nil, fmt.Errorf("tensor %q: %w", v.Name, err)
		}
		if int64(len(v.Data)) != expected {
			return nil, fmt.Errorf("tensor %q byte length %d does not match expected %d", v.Name, len(v.Data), expected)
		}
		metas[i] = wireTensorMeta{
			Name:       v.Name,
			DType:      v.DType,
			Shape:      append([]int64(nil), v.Shape...),
			ByteLength: expected,
		}
	}
	return metas, nil
}
