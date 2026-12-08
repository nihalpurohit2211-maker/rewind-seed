// ---------------------------------------------------------------------------
// JSON Schema -> Standard Schema bridge for `McpServer.registerTool`.
//
// `registerTool` requires a StandardSchemaWithJSON: a Standard Schema v1
// validator that also exposes `~standard.jsonSchema`. The nine tools in
// src/tools.js are written as plain JSON Schema, so this module wraps a zod
// validator around that schema while returning the ORIGINAL JSON Schema from
// `~standard.jsonSchema.input()`. That keeps `tools/list` byte-for-byte
// faithful (no `$schema`, no rewritten `required`) and still validates calls.
//
// Supported subset, exactly what the nine tools use: string/integer/number/
// boolean/array/object, properties, required, enum, description, default,
// minimum and additionalProperties:false.
// ---------------------------------------------------------------------------

import { z } from 'zod';

function zodFor(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new Error(
      `schema-bridge: expected a JSON Schema object, got ${JSON.stringify(schema)}`
    );
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    let base =
      schema.oneOf.length === 1
        ? zodFor(schema.oneOf[0])
        : z.union(schema.oneOf.map((sub) => zodFor(sub)));
    if (typeof schema.description === 'string' && schema.description.length > 0) {
      base = base.describe(schema.description);
    }
    if (schema.default !== undefined) {
      base = base.default(schema.default);
    }
    return base;
  }

  const type = schema.type;
  let base;

  switch (type) {
    case 'string':
      base = Array.isArray(schema.enum) ? z.enum(schema.enum) : z.string();
      break;
    case 'integer':
      base = z.number().int();
      break;
    case 'number':
      base = z.number();
      break;
    case 'boolean':
      base = z.boolean();
      break;
    case 'array':
      base = z.array(schema.items ? zodFor(schema.items) : z.any());
      break;
    case 'object': {
      const required = new Set(Array.isArray(schema.required) ? schema.required : []);
      const shape = {};
      for (const [key, child] of Object.entries(schema.properties ?? {})) {
        const built = zodFor(child);
        shape[key] = required.has(key) ? built : built.optional();
      }
      base = z.object(shape);
      if (schema.additionalProperties === false) {
        base = base.strict();
      } else {
        base = base.passthrough();
      }
      break;
    }
    default:
      throw new Error(
        `schema-bridge: unsupported JSON Schema type ${JSON.stringify(type)}`
      );
  }

  if (
    typeof schema.minimum === 'number' &&
    (type === 'integer' || type === 'number')
  ) {
    base = base.min(schema.minimum);
  }
  if (typeof schema.description === 'string' && schema.description.length > 0) {
    base = base.describe(schema.description);
  }
  if (schema.default !== undefined) {
    base = base.default(schema.default);
  }

  return base;
}

export function toZod(jsonSchema) {
  const inner = zodFor(jsonSchema);
  const standard = inner['~standard'];

  return {
    '~standard': {
      version: standard.version,
      vendor: standard.vendor,
      validate: (value) => standard.validate(value),
      jsonSchema: {
        input: () => jsonSchema,
        output: () => jsonSchema,
      },
    },
  };
}

export default toZod;
