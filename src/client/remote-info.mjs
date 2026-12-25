/**
 * Minimal `createTypertRemoteInfo` for the Client bundle.
 *
 * Why a local copy instead of the package: this repository builds its Client
 * artifact with `scripts/build.mjs` and ships no bundler, so a runtime
 * `require('@deepseek-ai/dsh-typert-protocol/remote-info')` would be a module
 * the Web shell's table does not serve. The function has no runtime imports
 * (its only dependency is the caller-supplied Zod), so reproducing it keeps the
 * artifact self-contained without changing behaviour.
 *
 * Shape verified against
 * `@deepseek-ai/dsh-typert-protocol/lib/types/remote-info.js` in the running
 * DSH (0.3.0-rc.5): descriptors carry `id/namespace/method/parameters/result`
 * plus lazy `input()` / `invoke()` for direct endpoints.
 */

/**
 * @param {{ package: string, methods: Record<string, object> }} spec - generated-method facts.
 * @param {object} zod - the Client's Zod runtime.
 * @returns {{ package: string, descriptors: object[], methods: Record<string, object> }}
 */
export function createMailRemoteInfo(spec, zod) {
  return new MailRemoteInfo(spec, zod);
}

/** Whether a live descriptor exposes the generated direct-call surface. */
export function isMailRemoteMethod(descriptor) {
  return descriptor.invocation.kind === 'direct' && descriptor.result.mode === 'strict'
    && 'input' in descriptor && typeof descriptor.input === 'function'
    && 'invoke' in descriptor && typeof descriptor.invoke === 'function';
}

class MailRemoteInfo {
  constructor(spec, zod) {
    this.spec = spec;
    this.zod = zod;
    this.index = undefined;
  }

  get package() {
    return this.spec.package;
  }

  get descriptors() {
    return this.resolve().descriptors;
  }

  get methods() {
    return this.resolve().methods;
  }

  resolve() {
    if (this.index !== undefined) return this.index;
    const zod = this.zod;
    const descriptors = [];
    const methods = Object.create(null);
    for (const [endpoint, definition] of Object.entries(this.spec.methods)) {
      const separator = endpoint.indexOf('/');
      const namespace = endpoint.slice(0, separator);
      const method = endpoint.slice(separator + 1);
      const parameters = definition.parameters.map((parameter) => ({ ...parameter, wire: parameter.wire ?? parameter.name }));
      const descriptor = {
        ...definition,
        id: `${this.spec.package}#${endpoint}`,
        namespace,
        method,
        parameters,
        result: definition.result.description === undefined ? definition.result : new ResultValue(definition.result),
      };
      if (definition.invocation.kind === 'direct') {
        const inputs = [];
        methods[endpoint] = Object.assign(descriptor, {
          input(options) {
            const strict = options?.strict === true;
            return (inputs[strict ? 1 : 0] ??= new NamedInput(parameters, strict, zod));
          },
          invoke(remote, input, signal) {
            const named = input;
            const values = parameters.map((parameter) => named[parameter.wire]);
            if (definition.cancellation !== undefined) values.push(signal);
            // Namespace access keeps the Gateway's mount checks and receiver policy.
            const receiver = Reflect.get(remote, namespace);
            return Reflect.get(receiver, method).apply(receiver, values);
          },
        });
      }
      descriptors.push(descriptor);
    }
    this.index = { descriptors, methods };
    return this.index;
  }
}

function optional(parameter) {
  return parameter.source === 'json' && parameter.acceptsUndefined === true;
}

class NamedInput {
  constructor(parameters, strict, zod) {
    this.parameters = parameters;
    this.strict = strict;
    this.zod = zod;
    this.schema = undefined;
    this.projection = undefined;
    this.create = () => (this.schema ??= this.zod.strictObject(Object.fromEntries(this.parameters.map((parameter) => {
      const value = this.codec(parameter).create();
      return [parameter.wire, optional(parameter) ? value.optional() : value.nonoptional()];
    }))));
  }

  codec(parameter) {
    return this.strict ? parameter.strictCodec : parameter.codec;
  }

  get jsonSchema() {
    return this.project().jsonSchema;
  }

  get jsonSchemaError() {
    return this.project().jsonSchemaError;
  }

  project() {
    if (this.projection !== undefined) return this.projection;
    const unavailable = this.parameters.find((parameter) => this.codec(parameter).jsonSchema === undefined);
    if (unavailable !== undefined) {
      this.projection = {
        jsonSchemaError: this.codec(unavailable).jsonSchemaError ?? `No JSON Schema for parameter ${unavailable.wire}`,
      };
      return this.projection;
    }
    this.projection = {
      jsonSchema: {
        type: 'object',
        properties: Object.fromEntries(this.parameters.map((parameter) => [parameter.wire, {
          ...this.codec(parameter).jsonSchema,
          ...(parameter.description === undefined ? {} : { description: parameter.description }),
        }])),
        required: this.parameters.filter((parameter) => !optional(parameter)).map((parameter) => parameter.wire),
        additionalProperties: false,
      },
    };
    return this.projection;
  }
}

class ResultValue {
  constructor(spec) {
    this.spec = spec;
    this.projection = undefined;
  }

  get mode() { return this.spec.mode; }
  get typeSymbol() { return this.spec.typeSymbol; }
  get create() { return this.spec.create; }
  get decode() { return this.spec.decode; }
  get encode() { return this.spec.encode; }
  get description() { return this.spec.description; }
  get jsonSchemaError() { return this.spec.jsonSchemaError; }

  get jsonSchema() {
    if (this.projection === undefined) {
      const schema = this.spec.jsonSchema;
      this.projection = { value: schema === undefined ? undefined : { ...schema, description: this.spec.description } };
    }
    return this.projection.value;
  }
}
