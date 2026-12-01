export function quote(value) {
  return JSON.stringify(value);
}

function words(value) {
  return String(value)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

export function pascalCase(value) {
  return words(value)
    .map((word) => `${word[0].toUpperCase()}${word.slice(1)}`)
    .join('');
}

export function lowerCamelCase(value) {
  const pascal = pascalCase(value);
  return `${pascal[0].toLowerCase()}${pascal.slice(1)}`;
}

export function tsPropertyName(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function uniqueRuntimeMessageTypes(runtime) {
  const types = new Set(runtime.schema_types.messages || []);
  for (const method of runtime.codec_maps) {
    types.add(method.request_type);
    types.add(method.response_type);
  }
  return [...types].sort();
}

export function runtimeMessageSchemas(runtime) {
  const byName = new Map((runtime.schema_types.message_schemas || []).map((schema) => [schema.name, schema]));
  return uniqueRuntimeMessageTypes(runtime).map((name) => byName.get(name) || { name, fields: [] });
}

export function runtimeEnumSchemas(runtime) {
  return runtime.schema_types.enum_schemas || [];
}

export function openApiSuccessSchema(operation) {
  return (operation.response_schemas || []).find((entry) => String(entry.status).startsWith('2'))?.schema
    || { kind: 'unknown' };
}

export function tsOpenApiType(schema) {
  const base = (() => {
    if (!schema || schema.kind === 'unknown') return 'Record<string, never>';
    if (schema.kind === 'ref') return schema.ref_name;
    if (schema.kind === 'enum') return schema.values.map(quote).join(' | ') || 'string';
    if (schema.kind === 'array') return `readonly (${tsOpenApiType(schema.items)})[]`;
    if (schema.kind === 'object') {
      if ((schema.properties || []).length === 0 && schema.additional_properties) {
        const valueType = schema.additional_properties.kind === 'unknown'
          ? 'unknown'
          : tsOpenApiType(schema.additional_properties);
        return `Record<string, ${valueType}>`;
      }
      if ((schema.properties || []).length > 0) {
        const fields = schema.properties.map((property) =>
          `readonly ${tsPropertyName(property.name)}${property.required ? '' : '?'}: ${tsOpenApiType(property.schema)}`);
        const objectType = `{ ${fields.join('; ')} }`;
        if (schema.additional_properties) {
          const valueType = schema.additional_properties.kind === 'unknown'
            ? 'unknown'
            : tsOpenApiType(schema.additional_properties);
          return `${objectType} & Record<string, ${valueType}>`;
        }
        return objectType;
      }
      return 'Record<string, unknown>';
    }
    if (schema.kind === 'union') return schema.variants.map(tsOpenApiType).join(' | ') || 'unknown';
    if (schema.type === 'string' || schema.format === 'date-time') return 'string';
    if (schema.type === 'boolean') return 'boolean';
    if (schema.type === 'integer' || schema.type === 'number') return 'number';
    return 'unknown';
  })();
  return schema?.nullable === true && !base.split(' | ').includes('null') ? `${base} | null` : base;
}

export function realmOperationTypeBase(operationId) {
  return `Realm${pascalCase(operationId)}Operation`;
}
