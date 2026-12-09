import type { Struct, Value } from '../../core-generated/runtime-protobuf/google/protobuf/struct';
import type { JsonObject } from '../../types';

// Renderer IPC accepts plain protobuf records. Generated message instances have a different prototype.
export function nimiRuntimeProtoStructToJson(value?: Struct): JsonObject {
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value?.fields ?? {})) {
    output[key] = nimiRuntimeProtoValueToJson(item);
  }
  return output as JsonObject;
}

export function nimiRuntimeJsonToProtoStruct(value: JsonObject): Struct {
  return {
    fields: Object.fromEntries(
      Object.entries(value ?? {}).map(([key, item]) => [key, nimiRuntimeJsonToProtoValue(item)]),
    ),
  };
}

function nimiRuntimeProtoValueToJson(value?: Value): unknown {
  switch (value?.kind.oneofKind) {
    case 'boolValue':
      return value.kind.boolValue;
    case 'numberValue':
      return value.kind.numberValue;
    case 'stringValue':
      return value.kind.stringValue;
    case 'structValue':
      return nimiRuntimeProtoStructToJson(value.kind.structValue);
    case 'listValue':
      return value.kind.listValue.values.map(nimiRuntimeProtoValueToJson);
    default:
      return null;
  }
}

function nimiRuntimeJsonToProtoValue(value: unknown): Value {
  if (value === null || value === undefined) {
    return { kind: { oneofKind: 'nullValue', nullValue: 0 } };
  }
  if (Array.isArray(value)) {
    return {
      kind: {
        oneofKind: 'listValue',
        listValue: { values: value.map(nimiRuntimeJsonToProtoValue) },
      },
    };
  }
  if (typeof value === 'number') {
    return { kind: { oneofKind: 'numberValue', numberValue: value } };
  }
  if (typeof value === 'boolean') {
    return { kind: { oneofKind: 'boolValue', boolValue: value } };
  }
  if (typeof value === 'string') {
    return { kind: { oneofKind: 'stringValue', stringValue: value } };
  }
  return {
    kind: {
      oneofKind: 'structValue',
      structValue: nimiRuntimeJsonToProtoStruct(value as JsonObject),
    },
  };
}
