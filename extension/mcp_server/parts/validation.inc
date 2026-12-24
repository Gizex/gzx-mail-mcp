            function validateAgainstSchema(value, schema, path, errors) {
              if (!schema || value === undefined || value === null) return;

              const expectedType = schema.type;
              if (expectedType === "array") {
                if (!Array.isArray(value)) {
                  errors.push(`Parameter '${path}' must be an array, got ${typeof value}`);
                  return;
                }
                if (schema.items) {
                  for (let i = 0; i < value.length; i++) {
                    // Array items are never nullable: validateAgainstSchema
                    // returns early on null/undefined, so a null item would
                    // otherwise skip the item schema entirely. Reject explicitly.
                    if (value[i] === null || value[i] === undefined) {
                      errors.push(`Parameter '${path}[${i}]' must not be null`);
                      continue;
                    }
                    validateAgainstSchema(value[i], schema.items, `${path}[${i}]`, errors);
                  }
                }
              } else if (expectedType === "object") {
                if (typeof value !== "object" || Array.isArray(value)) {
                  errors.push(`Parameter '${path}' must be an object, got ${Array.isArray(value) ? "array" : typeof value}`);
                  return;
                }
                const nestedProps = schema.properties || {};
                const nestedRequired = schema.required || [];
                // Inline attachment objects accept `content` as a legacy alias,
                // but runtime uses `base64` whenever it is present. Do not reject
                // an ignored `content` value after the preferred payload validates.
                const hasPreferredBase64 = value.base64 !== undefined
                  && value.base64 !== null
                  && nestedProps.base64?.contentEncoding === "base64"
                  && nestedProps.content?.contentEncoding === "base64";
                for (const r of nestedRequired) {
                  if (value[r] === undefined || value[r] === null) {
                    errors.push(`Missing required parameter: ${path}.${r}`);
                  }
                }
                for (const [k, v] of Object.entries(value)) {
                  if (k === "content" && hasPreferredBase64) continue;
                  const has = Object.prototype.hasOwnProperty.call(nestedProps, k);
                  if (!has) {
                    if (schema.additionalProperties === false) {
                      errors.push(`Unknown parameter: ${path}.${k}`);
                    }
                    continue;
                  }
                  validateAgainstSchema(v, nestedProps[k], `${path}.${k}`, errors);
                }
              } else if (expectedType === "integer") {
                if (typeof value !== "number" || !Number.isInteger(value)) {
                  errors.push(`Parameter '${path}' must be an integer, got ${typeof value === "number" ? "non-integer number" : typeof value}`);
                  return;
                }
              } else if (expectedType && typeof value !== expectedType) {
                errors.push(`Parameter '${path}' must be ${expectedType}, got ${typeof value}`);
                return;
              }

              if (expectedType === "string") {
                if (schema.minLength !== undefined && value.length < schema.minLength) {
                  errors.push(`Parameter '${path}' must contain at least ${schema.minLength} character(s)`);
                }
                if (schema.contentEncoding === "base64" && !isValidBase64(value)) {
                  errors.push(`Parameter '${path}' must contain valid base64 data`);
                }
              }

              // anyOf: accept the value when one or more branches validate.
              if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
                let matched = 0;
                const branchFailures = [];
                for (const branch of schema.anyOf) {
                  const branchErrors = [];
                  validateAgainstSchema(value, branch, path, branchErrors);
                  if (branchErrors.length === 0) matched++;
                  else branchFailures.push(branchErrors);
                }
                if (matched === 0) {
                  const details = [...new Set(branchFailures.flat())].join("; ");
                  errors.push(`Parameter '${path}' did not match any required schema alternative${details ? `: ${details}` : ""}`);
                }
              }

              // oneOf: accept the value if exactly one branch validates clean.
              // Used by the attachments array items (string | object).
              if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
                let matched = 0;
                const branchFailures = [];
                for (const branch of schema.oneOf) {
                  const branchErrors = [];
                  validateAgainstSchema(value, branch, path, branchErrors);
                  if (branchErrors.length === 0) matched++;
                  else branchFailures.push(branchErrors);
                }
                if (matched === 0) {
                  const details = [...new Set(branchFailures.flat())].join("; ");
                  errors.push(`Parameter '${path}' did not match any allowed schema variant${details ? `: ${details}` : ""}`);
                } else if (matched > 1) {
                  errors.push(`Parameter '${path}' matched more than one schema variant`);
                }
              }

              // enum: explicit value allow-list (e.g. bodyFormat).
              if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
                errors.push(`Parameter '${path}' must be one of ${JSON.stringify(schema.enum)}, got ${JSON.stringify(value)}`);
              }
            }
            // END TOOL SCHEMA VALIDATOR

            // BEGIN TOOL CALL DISPATCH
            function validateToolArgs(name, args, dryRunBlockers) {
              const tool = buildTools().find(t => t.name === name);
              const schema = tool?.inputSchema;
              if (!schema) return [`Unknown tool: ${name}`];

              const errors = [];
              const props = schema.properties || {};
              const required = schema.required || [];

              // Check required fields
              for (const key of required) {
                if (args[key] === undefined || args[key] === null) {
                  errors.push(`Missing required parameter: ${key}`);
                }
              }

              // Check types and reject unknown properties
              for (const [key, value] of Object.entries(args)) {
                // Use hasOwnProperty to prevent inherited properties like
                // 'constructor' or 'toString' from bypassing unknown-param checks.
                const propSchema = Object.prototype.hasOwnProperty.call(props, key) ? props[key] : undefined;
                if (!propSchema) {
                  errors.push(`Unknown parameter: ${key}`);
                  continue;
                }
                if (value === undefined || value === null) continue;
                const issues = dryRunBlockers && name === "dryRunCompose" && (key === "headers" || key === "inlineImages")
                  ? dryRunBlockers : errors;

                // minItems/maxItems sit outside validateAgainstSchema (which covers
                // type/items/object/integer/oneOf/enum); keep the array-length bounds
                // so the v0.6.0 getMessages-batch caps stay enforced. An over-long
                // array is rejected before its items are walked.
                if (propSchema.type === "array" && Array.isArray(value)) {
                  if (propSchema.minItems !== undefined && value.length < propSchema.minItems) {
                    issues.push(`Parameter '${key}' must contain at least ${propSchema.minItems} item(s)`);
                  }
                  if (propSchema.maxItems !== undefined && value.length > propSchema.maxItems) {
                    issues.push(`Parameter '${key}' must contain at most ${propSchema.maxItems} item(s)`);
                    continue;
                  }
                }
                validateAgainstSchema(value, propSchema, key, issues);
              }

              return errors;
            }

            /**
             * Coerce tool arguments to match expected schema types.
             * MCP clients may send "true"/"false" as strings for booleans,
             * "50" as strings for numbers, or JSON-encoded arrays as strings.
             * Mutates and returns the args object.
             */
            function coerceToolArgs(name, args) {
              const tool = buildTools().find(t => t.name === name);
              const schema = tool?.inputSchema;
              if (!schema) return args;
              const props = schema.properties || {};
              for (const [key, value] of Object.entries(args)) {
                if (value === undefined || value === null) continue;
                const propSchema = Object.prototype.hasOwnProperty.call(props, key) ? props[key] : undefined;
                if (!propSchema) continue;
                const variants = propSchema.anyOf;
                const expected = propSchema.type ?? (variants?.length === 2 && variants.some(variant => variant.type === "null")
                  ? variants.find(variant => variant.type !== "null")?.type
                  : undefined);
                if (expected === "boolean" && typeof value === "string") {
                  if (value === "true") args[key] = true;
                  else if (value === "false") args[key] = false;
                } else if (expected === "number" && typeof value === "string") {
                  // Reject blank/whitespace strings -- Number("") is 0 which
                  // would silently coerce empty input into a valid number.
                  if (value.trim() === "") continue;
                  const n = Number(value);
                  if (Number.isFinite(n)) args[key] = n;
                } else if (expected === "integer" && typeof value === "string") {
                  if (value.trim() === "") continue;
                  const n = Number(value);
                  if (Number.isFinite(n) && Number.isInteger(n)) args[key] = n;
                } else if (expected === "array" && typeof value === "string" && key !== "inlineImages") {
                  try {
                    const parsed = JSON.parse(value);
                    if (Array.isArray(parsed)) args[key] = parsed;
                  } catch (e) {
                    // Leave value as-is so validator surfaces a typed error to the client.
                    console.warn(`gzx-mail-mcp: coerceToolArgs JSON.parse failed for key=${key}:`, e.message);
                  }
                }
              }
              return args;
            }
