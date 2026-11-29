// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package ortworker

import (
	"encoding/binary"
	"fmt"
	"math"
)

const (
	ExpectedORTVersion    = "1.31.0"
	ORTAPIVersion         = uint32(31)
	DefaultIntraOpThreads = 2
	DefaultInterOpThreads = 1
	MaxBoundedThreads     = 4

	MaxFrameHeaderBytes  = 1 << 20  // 1 MiB
	MaxFramePayloadBytes = 64 << 20 // 64 MiB
	MaxTensorCount       = 64
	MaxTensorRank        = 8
)

// ONNXTensorElementDataType values from official Microsoft.ML.OnnxRuntime 1.31.0 onnxruntime_c_api.h.
const (
	onnxElementTypeUndefined int32 = 0
	onnxElementTypeFloat     int32 = 1
	onnxElementTypeUint8     int32 = 2
	onnxElementTypeInt8      int32 = 3
	onnxElementTypeUint16    int32 = 4
	onnxElementTypeInt16     int32 = 5
	onnxElementTypeInt32     int32 = 6
	onnxElementTypeInt64     int32 = 7
	onnxElementTypeString    int32 = 8
	onnxElementTypeBool      int32 = 9
	onnxElementTypeFloat16   int32 = 10
	onnxElementTypeDouble    int32 = 11
	onnxElementTypeUint32    int32 = 12
	onnxElementTypeUint64    int32 = 13
)

type TensorDType string

const (
	DTypeFloat32 TensorDType = "float32"
	DTypeFloat64 TensorDType = "float64"
	DTypeInt64   TensorDType = "int64"
	DTypeInt32   TensorDType = "int32"
	DTypeInt16   TensorDType = "int16"
	DTypeInt8    TensorDType = "int8"
	DTypeUint8   TensorDType = "uint8"
	DTypeBool    TensorDType = "bool"
)

func (d TensorDType) onnxType() (int32, error) {
	switch d {
	case DTypeFloat32:
		return onnxElementTypeFloat, nil
	case DTypeFloat64:
		return onnxElementTypeDouble, nil
	case DTypeInt64:
		return onnxElementTypeInt64, nil
	case DTypeInt32:
		return onnxElementTypeInt32, nil
	case DTypeInt16:
		return onnxElementTypeInt16, nil
	case DTypeInt8:
		return onnxElementTypeInt8, nil
	case DTypeUint8:
		return onnxElementTypeUint8, nil
	case DTypeBool:
		return onnxElementTypeBool, nil
	default:
		return onnxElementTypeUndefined, fmt.Errorf("unsupported tensor dtype %q", d)
	}
}

func dtypeFromONNX(code int32) (TensorDType, error) {
	switch code {
	case onnxElementTypeFloat:
		return DTypeFloat32, nil
	case onnxElementTypeDouble:
		return DTypeFloat64, nil
	case onnxElementTypeInt64:
		return DTypeInt64, nil
	case onnxElementTypeInt32:
		return DTypeInt32, nil
	case onnxElementTypeInt16:
		return DTypeInt16, nil
	case onnxElementTypeInt8:
		return DTypeInt8, nil
	case onnxElementTypeUint8:
		return DTypeUint8, nil
	case onnxElementTypeBool:
		return DTypeBool, nil
	default:
		return "", fmt.Errorf("unsupported ONNX element type %d", code)
	}
}

func (d TensorDType) ByteSize() (int, error) {
	switch d {
	case DTypeFloat32, DTypeInt32:
		return 4, nil
	case DTypeFloat64, DTypeInt64:
		return 8, nil
	case DTypeInt16:
		return 2, nil
	case DTypeInt8, DTypeUint8, DTypeBool:
		return 1, nil
	default:
		return 0, fmt.Errorf("unsupported tensor dtype %q", d)
	}
}

type ErrorCode string

const (
	ErrCodeInvalidRequest         ErrorCode = "invalid_request"
	ErrCodeLibraryLoad            ErrorCode = "library_load"
	ErrCodeModelLoad              ErrorCode = "model_load"
	ErrCodeInference              ErrorCode = "inference"
	ErrCodeUnsupported            ErrorCode = "unsupported"
	ErrCodeCanceled               ErrorCode = "canceled"
	ErrCodeTerminationUnconfirmed ErrorCode = "termination_unconfirmed"
)

type WorkerError struct {
	Code ErrorCode `json:"code"`
	Msg  string    `json:"message"`
}

func (e *WorkerError) Error() string {
	if e == nil {
		return ""
	}
	if e.Code == "" {
		return e.Msg
	}
	return fmt.Sprintf("ort worker (%s): %s", e.Code, e.Msg)
}

func workerError(code ErrorCode, err error) error {
	if err == nil {
		return nil
	}
	return &WorkerError{Code: code, Msg: err.Error()}
}

type ServerConfig struct {
	LibraryPath           string
	ExpectedLibrarySHA256 string
	ExpectedArchiveSHA256 string
}

type TensorSpec struct {
	Name  string      `json:"name"`
	DType TensorDType `json:"dtype"`
	Shape []int64     `json:"shape"`
}

type TensorValue struct {
	Name  string
	DType TensorDType
	Shape []int64
	Data  []byte
}

func Float32Tensor(name string, shape []int64, values []float32) (TensorValue, error) {
	elemCount, err := checkedShapeElements(shape)
	if err != nil {
		return TensorValue{}, fmt.Errorf("float32 tensor %q: %w", name, err)
	}
	if elemCount != int64(len(values)) {
		return TensorValue{}, fmt.Errorf("float32 tensor %q element count %d does not match shape %v", name, len(values), shape)
	}
	raw := make([]byte, len(values)*4)
	for i, v := range values {
		binary.LittleEndian.PutUint32(raw[i*4:], math.Float32bits(v))
	}
	return TensorValue{
		Name:  name,
		DType: DTypeFloat32,
		Shape: append([]int64(nil), shape...),
		Data:  raw,
	}, nil
}

func Int64Tensor(name string, shape []int64, values []int64) (TensorValue, error) {
	elemCount, err := checkedShapeElements(shape)
	if err != nil {
		return TensorValue{}, fmt.Errorf("int64 tensor %q: %w", name, err)
	}
	if elemCount != int64(len(values)) {
		return TensorValue{}, fmt.Errorf("int64 tensor %q element count %d does not match shape %v", name, len(values), shape)
	}
	raw := make([]byte, len(values)*8)
	for i, v := range values {
		binary.LittleEndian.PutUint64(raw[i*8:], uint64(v))
	}
	return TensorValue{
		Name:  name,
		DType: DTypeInt64,
		Shape: append([]int64(nil), shape...),
		Data:  raw,
	}, nil
}

func (t TensorValue) Float32Data() ([]float32, error) {
	if t.DType != DTypeFloat32 {
		return nil, fmt.Errorf("tensor %q dtype is %q, want %q", t.Name, t.DType, DTypeFloat32)
	}
	if len(t.Data)%4 != 0 {
		return nil, fmt.Errorf("tensor %q float32 byte length %d is not a multiple of 4", t.Name, len(t.Data))
	}
	out := make([]float32, len(t.Data)/4)
	for i := range out {
		out[i] = math.Float32frombits(binary.LittleEndian.Uint32(t.Data[i*4:]))
	}
	return out, nil
}

func (t TensorValue) Int64Data() ([]int64, error) {
	if t.DType != DTypeInt64 {
		return nil, fmt.Errorf("tensor %q dtype is %q, want %q", t.Name, t.DType, DTypeInt64)
	}
	if len(t.Data)%8 != 0 {
		return nil, fmt.Errorf("tensor %q int64 byte length %d is not a multiple of 8", t.Name, len(t.Data))
	}
	out := make([]int64, len(t.Data)/8)
	for i := range out {
		out[i] = int64(binary.LittleEndian.Uint64(t.Data[i*8:]))
	}
	return out, nil
}

func checkedShapeElements(shape []int64) (int64, error) {
	if len(shape) > MaxTensorRank {
		return 0, fmt.Errorf("tensor rank %d exceeds limit %d", len(shape), MaxTensorRank)
	}
	elements := int64(1)
	for _, dim := range shape {
		if dim < 0 {
			return 0, fmt.Errorf("tensor dimension %d must be non-negative", dim)
		}
		if dim == 0 {
			return 0, nil
		}
		if elements > math.MaxInt64/dim {
			return 0, fmt.Errorf("tensor element count overflows int64")
		}
		elements *= dim
	}
	return elements, nil
}

func checkedTensorByteLength(dtype TensorDType, shape []int64) (int64, error) {
	elemSize, err := dtype.ByteSize()
	if err != nil {
		return 0, err
	}
	elements, err := checkedShapeElements(shape)
	if err != nil {
		return 0, err
	}
	if elements > MaxFramePayloadBytes/int64(elemSize) {
		return 0, fmt.Errorf("tensor payload exceeds %d byte bound", MaxFramePayloadBytes)
	}
	return elements * int64(elemSize), nil
}

type ProbeResult struct {
	ORTVersion string   `json:"ort_version"`
	APIVersion uint32   `json:"api_version"`
	Providers  []string `json:"providers"`
}

type LoadRequest struct {
	ModelPath      string `json:"model_path"`
	IntraOpThreads int    `json:"intra_op_threads,omitempty"`
	InterOpThreads int    `json:"inter_op_threads,omitempty"`
}

type LoadResult struct {
	Reused  bool         `json:"reused"`
	Inputs  []TensorSpec `json:"inputs"`
	Outputs []TensorSpec `json:"outputs"`
}

type RunRequest struct {
	Inputs      []TensorValue
	OutputNames []string
}

type RunResult struct {
	Outputs []TensorValue
}
