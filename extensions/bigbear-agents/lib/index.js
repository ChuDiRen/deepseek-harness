import { access, constants, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
//#region node_modules/.pnpm/@deepseek-ai+cosmokit@1.8.6/node_modules/@deepseek-ai/cosmokit/lib/index.js
/** Return true when a value is `null` or `undefined`. */
function isNullable(value) {
	return value === null || value === void 0;
}
/** Return true for non-array object values. */
function isPlainObject(data) {
	return data && typeof data === "object" && !Array.isArray(data);
}
/** Filter object entries and return a new object. */
function filterKeys(object, filter) {
	return Object.fromEntries(Object.entries(object).filter(([key, value]) => filter(key, value)));
}
/** Map object values while preserving the original key set. */
function mapValues(object, transform) {
	return Object.fromEntries(Object.entries(object).map(([key, value]) => [key, transform(value, key)]));
}
/** Pick selected keys from an object, optionally including `undefined` values. */
function pick(source, keys, forced) {
	if (!keys) return { ...source };
	const result = {};
	for (const key of keys) if (forced || source[key] !== void 0) result[key] = source[key];
	return result;
}
/** Shared config references used by schema validators and plugin runtimes. */
const write = Symbol.for("cosmokit.volatile.write");
function snapshot(value, ancestors = /* @__PURE__ */ new Set()) {
	if (typeof value === "function") throw new TypeError("volatile config cannot contain functions");
	if (value === null || typeof value !== "object") return value;
	if (ancestors.has(value)) throw new TypeError("volatile config cannot contain cycles");
	ancestors.add(value);
	try {
		if (Array.isArray(value)) return Object.freeze(value.map((item) => snapshot(item, ancestors)));
		if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError("volatile config objects must be plain objects or arrays");
		return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item, ancestors)])));
	} finally {
		ancestors.delete(value);
	}
}
/**
* Create a detached reference containing an immutable copy of the supplied data.
* @param value - validated config data; class instances and functions are unsupported.
* @returns a reference whose value is updated only by its owning runtime.
*/
function createVolatile(value) {
	let current = snapshot(value);
	return Object.freeze({
		get: () => current,
		[write]: (value) => {
			current = value;
		}
	});
}
/**
* Identify references across ESM/CJS copies of the shared library.
* @param value - a parsed config value.
* @returns whether the value implements the shared reference protocol.
*/
function isVolatile(value) {
	return typeof value === "object" && value !== null && write in value;
}
/** Test values using `instanceof` with a `toStringTag` fallback. */
function is(type, value) {
	if (arguments.length === 1) return (value) => is(type, value);
	return type in globalThis && value instanceof globalThis[type] || Object.prototype.toString.call(value).slice(8, -1) === type;
}
function isArrayBufferLike(value) {
	return is("ArrayBuffer", value) || is("SharedArrayBuffer", value);
}
function isArrayBufferSource(value) {
	return isArrayBufferLike(value) || ArrayBuffer.isView(value);
}
/** Binary source detection and base64/hex conversion helpers. */
var Binary;
(function(Binary) {
	Binary.is = isArrayBufferLike;
	Binary.isSource = isArrayBufferSource;
	function fromSource(source) {
		if (ArrayBuffer.isView(source)) return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
		else return source;
	}
	Binary.fromSource = fromSource;
	function toBase64(source) {
		source = fromSource(source);
		if (typeof Buffer !== "undefined") return Buffer.from(source).toString("base64");
		let binary = "";
		const bytes = new Uint8Array(source);
		for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
		return btoa(binary);
	}
	Binary.toBase64 = toBase64;
	function fromBase64(source) {
		if (typeof Buffer !== "undefined") return fromSource(Buffer.from(source, "base64"));
		return Uint8Array.from(atob(source), (c) => c.charCodeAt(0));
	}
	Binary.fromBase64 = fromBase64;
	function toHex(source) {
		source = fromSource(source);
		if (typeof Buffer !== "undefined") return Buffer.from(source).toString("hex");
		return Array.from(new Uint8Array(source), (byte) => byte.toString(16).padStart(2, "0")).join("");
	}
	Binary.toHex = toHex;
	function fromHex(source) {
		if (typeof Buffer !== "undefined") return fromSource(Buffer.from(source, "hex"));
		const hex = source.length % 2 === 0 ? source : source.slice(0, source.length - 1);
		const buffer = [];
		for (let i = 0; i < hex.length; i += 2) buffer.push(parseInt(`${hex[i]}${hex[i + 1]}`, 16));
		return Uint8Array.from(buffer).buffer;
	}
	Binary.fromHex = fromHex;
})(Binary || (Binary = {}));
Binary.fromBase64;
Binary.toBase64;
Binary.fromHex;
Binary.toHex;
/** Deep-clone common JavaScript values while preserving prototypes and cycles. */
function clone(source, refs = /* @__PURE__ */ new Map()) {
	if (!source || typeof source !== "object") return source;
	if (is("Date", source)) return new Date(source.valueOf());
	if (is("RegExp", source)) return new RegExp(source.source, source.flags);
	if (isArrayBufferLike(source)) return source.slice(0);
	if (ArrayBuffer.isView(source)) return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
	const cached = refs.get(source);
	if (cached) return cached;
	if (Array.isArray(source)) {
		const result = [];
		refs.set(source, result);
		source.forEach((value, index) => {
			result[index] = Reflect.apply(clone, null, [value, refs]);
		});
		return result;
	}
	const result = Object.create(Object.getPrototypeOf(source));
	refs.set(source, result);
	for (const key of Reflect.ownKeys(source)) {
		const descriptor = { ...Reflect.getOwnPropertyDescriptor(source, key) };
		if ("value" in descriptor) descriptor.value = Reflect.apply(clone, null, [descriptor.value, refs]);
		Reflect.defineProperty(result, key, descriptor);
	}
	return result;
}
/**
* Compare values recursively, treating two volatile references as equal regardless of value.
* Strict comparison distinguishes null/undefined, treats opaque objects by identity,
* compares URLs by normalized href, treats array holes as undefined, and considers distinct cyclic structures unequal.
* @param a - first value.
* @param b - second value.
* @param strict - whether to require strict data equality outside volatile references.
* @returns whether the values compare equal.
*/
function deepEqual(a, b, strict) {
	const ancestors = /* @__PURE__ */ new Set();
	function compare(a, b) {
		if (a === b) return true;
		if (isVolatile(a) || isVolatile(b)) return isVolatile(a) && isVolatile(b);
		if (!strict && isNullable(a) && isNullable(b)) return true;
		if (typeof a !== typeof b || typeof a !== "object" || !a || !b) return false;
		if (ancestors.has(a)) return false;
		function check(test, then) {
			return test(a) ? test(b) ? then(a, b) : false : test(b) ? false : void 0;
		}
		ancestors.add(a);
		try {
			return check(Array.isArray, (a, b) => {
				if (a.length !== b.length) return false;
				for (let index = 0; index < a.length; index++) if (!compare(a[index], b[index])) return false;
				return true;
			}) ?? check(is("Date"), (a, b) => a.valueOf() === b.valueOf()) ?? check(is("URL"), (a, b) => a.href === b.href) ?? check(is("RegExp"), (a, b) => a.source === b.source && a.flags === b.flags) ?? check(isArrayBufferLike, (a, b) => {
				if (a.byteLength !== b.byteLength) return false;
				const viewA = new Uint8Array(a);
				const viewB = new Uint8Array(b);
				for (let i = 0; i < viewA.length; i++) if (viewA[i] !== viewB[i]) return false;
				return true;
			}) ?? ((!strict || [a, b].every((value) => Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) && Object.keys({
				...a,
				...b
			}).every((key) => compare(a[key], b[key])));
		} finally {
			ancestors.delete(a);
		}
	}
	return compare(a, b);
}
/** Time constants plus parsing and formatting helpers. */
var Time;
(function(Time) {
	Time.millisecond = 1;
	Time.second = 1e3;
	Time.minute = Time.second * 60;
	Time.hour = Time.minute * 60;
	Time.day = Time.hour * 24;
	Time.week = Time.day * 7;
	let timezoneOffset = (/* @__PURE__ */ new Date()).getTimezoneOffset();
	function setTimezoneOffset(offset) {
		timezoneOffset = offset;
	}
	Time.setTimezoneOffset = setTimezoneOffset;
	function getTimezoneOffset() {
		return timezoneOffset;
	}
	Time.getTimezoneOffset = getTimezoneOffset;
	function getDateNumber(date = /* @__PURE__ */ new Date(), offset) {
		if (typeof date === "number") date = new Date(date);
		if (offset === void 0) offset = timezoneOffset;
		return Math.floor((date.valueOf() / Time.minute - offset) / 1440);
	}
	Time.getDateNumber = getDateNumber;
	function fromDateNumber(value, offset) {
		const date = new Date(value * Time.day);
		if (offset === void 0) offset = timezoneOffset;
		return new Date(+date + offset * Time.minute);
	}
	Time.fromDateNumber = fromDateNumber;
	const numeric = /\d+(?:\.\d+)?/.source;
	const timeRegExp = new RegExp(`^${[
		"w(?:eek(?:s)?)?",
		"d(?:ay(?:s)?)?",
		"h(?:our(?:s)?)?",
		"m(?:in(?:ute)?(?:s)?)?",
		"s(?:ec(?:ond)?(?:s)?)?"
	].map((unit) => `(${numeric}${unit})?`).join("")}$`);
	function parseTime(source) {
		const capture = timeRegExp.exec(source);
		if (!capture) return 0;
		return (parseFloat(capture[1]) * Time.week || 0) + (parseFloat(capture[2]) * Time.day || 0) + (parseFloat(capture[3]) * Time.hour || 0) + (parseFloat(capture[4]) * Time.minute || 0) + (parseFloat(capture[5]) * Time.second || 0);
	}
	Time.parseTime = parseTime;
	function parseDate(date) {
		const parsed = parseTime(date);
		if (parsed) date = Date.now() + parsed;
		else if (/^\d{1,2}(:\d{1,2}){1,2}$/.test(date)) date = `${(/* @__PURE__ */ new Date()).toLocaleDateString()}-${date}`;
		else if (/^\d{1,2}-\d{1,2}-\d{1,2}(:\d{1,2}){1,2}$/.test(date)) date = `${(/* @__PURE__ */ new Date()).getFullYear()}-${date}`;
		return date ? new Date(date) : /* @__PURE__ */ new Date();
	}
	Time.parseDate = parseDate;
	function format(ms) {
		const abs = Math.abs(ms);
		if (abs >= Time.day - Time.hour / 2) return Math.round(ms / Time.day) + "d";
		else if (abs >= Time.hour - Time.minute / 2) return Math.round(ms / Time.hour) + "h";
		else if (abs >= Time.minute - Time.second / 2) return Math.round(ms / Time.minute) + "m";
		else if (abs >= Time.second) return Math.round(ms / Time.second) + "s";
		return ms + "ms";
	}
	Time.format = format;
	function toDigits(source, length = 2) {
		return source.toString().padStart(length, "0");
	}
	Time.toDigits = toDigits;
	function template(template, time = /* @__PURE__ */ new Date()) {
		return template.replace("yyyy", time.getFullYear().toString()).replace("yy", time.getFullYear().toString().slice(2)).replace("MM", toDigits(time.getMonth() + 1)).replace("dd", toDigits(time.getDate())).replace("hh", toDigits(time.getHours())).replace("mm", toDigits(time.getMinutes())).replace("ss", toDigits(time.getSeconds())).replace("SSS", toDigits(time.getMilliseconds(), 3));
	}
	Time.template = template;
})(Time || (Time = {}));
//#endregion
//#region node_modules/.pnpm/@deepseek-ai+schemastery@3.18.5/node_modules/@deepseek-ai/schemastery/lib/index.mjs
const kSchema = Symbol.for("schemastery");
const kValidationError = Symbol.for("ValidationError");
globalThis.__schemastery_index__ ??= 0;
globalThis.__schemastery_refs__ = void 0;
var ValidationError = class extends TypeError {
	options;
	name = "ValidationError";
	constructor(message, options) {
		let prefix = "$";
		for (const segment of options.path || []) if (typeof segment === "string") prefix += "." + segment;
		else if (typeof segment === "number") prefix += "[" + segment + "]";
		else if (typeof segment === "symbol") prefix += `[Symbol(${segment.toString()})]`;
		if (prefix.startsWith(".")) prefix = prefix.slice(1);
		super((prefix === "$" ? "" : `${prefix} `) + message);
		this.options = options;
	}
	static is(error) {
		return !!error?.[kValidationError];
	}
};
Object.defineProperty(ValidationError.prototype, kValidationError, { value: true });
const Schema = function(options) {
	const schema = function(data, options = {}) {
		return Schema.resolve(data, schema, options)[0];
	};
	if (options.refs) {
		const refs = mapValues(options.refs, (options) => new Schema(options));
		const getRef = (uid) => refs[uid];
		for (const key in refs) {
			const options = refs[key];
			options.sKey = getRef(options.sKey);
			options.inner = getRef(options.inner);
			options.list = options.list && options.list.map(getRef);
			options.dict = options.dict && mapValues(options.dict, getRef);
		}
		return refs[options.uid];
	}
	Object.assign(schema, options);
	if (typeof schema.callback === "string") try {
		schema.callback = new Function("return " + schema.callback)();
	} catch {}
	Object.defineProperty(schema, "uid", { value: globalThis.__schemastery_index__++ });
	Object.setPrototypeOf(schema, Schema.prototype);
	schema.meta ||= {};
	schema.toString = schema.toString.bind(schema);
	return schema;
};
Schema.prototype = Object.create(Function.prototype);
Schema.prototype[kSchema] = true;
Object.defineProperty(Schema.prototype, "~standard", { get() {
	return {
		version: 1,
		vendor: "schemastery",
		validate: (value) => {
			try {
				return { value: Schema.resolve(value, this, {})[0] };
			} catch (error) {
				if (ValidationError.is(error)) return { issues: [{
					message: error.message,
					path: error.options.path
				}] };
				throw error;
			}
		}
	};
} });
Schema.ValidationError = ValidationError;
Schema.prototype.toJSON = function toJSON() {
	if (globalThis.__schemastery_refs__) {
		globalThis.__schemastery_refs__[this.uid] ??= JSON.parse(JSON.stringify({ ...this }));
		return this.uid;
	}
	globalThis.__schemastery_refs__ = { [this.uid]: { ...this } };
	globalThis.__schemastery_refs__[this.uid] = JSON.parse(JSON.stringify({ ...this }));
	const result = {
		uid: this.uid,
		refs: globalThis.__schemastery_refs__
	};
	globalThis.__schemastery_refs__ = void 0;
	return result;
};
Schema.prototype.set = function set(key, value) {
	this.dict[key] = value;
	return this;
};
Schema.prototype.push = function push(value) {
	this.list.push(value);
	return this;
};
function mergeDesc(original, messages) {
	const result = typeof original === "string" ? { "": original } : { ...original };
	for (const locale in messages) {
		const value = messages[locale];
		if (value?.$description || value?.$desc) result[locale] = value.$description || value.$desc;
		else if (typeof value === "string") result[locale] = value;
	}
	return result;
}
function getInner(value) {
	return value?.$value ?? value?.$inner;
}
function extractKeys(data) {
	return filterKeys(data ?? {}, (key) => !key.startsWith("$"));
}
Schema.prototype.i18n = function i18n(messages) {
	const schema = Schema(this);
	const desc = mergeDesc(schema.meta.description, messages);
	if (Object.keys(desc).length) schema.meta.description = desc;
	if (schema.dict) schema.dict = mapValues(schema.dict, (inner, key) => {
		return inner.i18n(mapValues(messages, (data) => getInner(data)?.[key] ?? data?.[key]));
	});
	if (schema.list) schema.list = schema.list.map((inner, index) => {
		return inner.i18n(mapValues(messages, (data = {}) => {
			if (Array.isArray(getInner(data))) return getInner(data)[index];
			if (Array.isArray(data)) return data[index];
			return extractKeys(data);
		}));
	});
	if (schema.inner) schema.inner = schema.inner.i18n(mapValues(messages, (data) => {
		if (getInner(data)) return getInner(data);
		return extractKeys(data);
	}));
	if (schema.sKey) schema.sKey = schema.sKey.i18n(mapValues(messages, (data) => data?.$key));
	return schema;
};
Schema.prototype.extra = function extra(key, value) {
	const schema = Schema(this);
	schema.meta = {
		...schema.meta,
		[key]: value
	};
	return schema;
};
for (const key of [
	"required",
	"disabled",
	"collapse",
	"hidden",
	"loose"
]) Object.assign(Schema.prototype, { [key](value = true) {
	const schema = Schema(this);
	schema.meta = {
		...schema.meta,
		[key]: value
	};
	return schema;
} });
Schema.prototype.deprecated = function deprecated() {
	const schema = Schema(this);
	schema.meta.badges ||= [];
	schema.meta.badges.push({
		text: "deprecated",
		type: "danger"
	});
	return schema;
};
Schema.prototype.experimental = function experimental() {
	const schema = Schema(this);
	schema.meta.badges ||= [];
	schema.meta.badges.push({
		text: "experimental",
		type: "warning"
	});
	return schema;
};
Schema.prototype.pattern = function pattern(regexp) {
	const schema = Schema(this);
	const pattern = pick(regexp, ["source", "flags"]);
	schema.meta = {
		...schema.meta,
		pattern
	};
	return schema;
};
Schema.prototype.simplify = function simplify(value) {
	if (isVolatile(value)) value = value.get();
	if (deepEqual(value, this.meta.default, this.type === "dict")) return null;
	if (isNullable(value)) return value;
	if (this.type === "object" || this.type === "dict") {
		const result = {};
		for (const key in value) {
			const item = (this.type === "object" ? this.dict[key] : this.inner)?.simplify(value[key]);
			if (this.type === "dict" || !isNullable(item)) result[key] = item;
		}
		if (deepEqual(result, this.meta.default, this.type === "dict")) return null;
		return result;
	} else if (this.type === "array" || this.type === "tuple") {
		const result = [];
		value.forEach((value, index) => {
			const schema = this.type === "array" ? this.inner : this.list[index];
			const item = schema ? schema.simplify(value) : value;
			result.push(item);
		});
		return result;
	} else if (this.type === "intersect") {
		const result = {};
		for (const item of this.list) Object.assign(result, item.simplify(value));
		return result;
	} else if (this.type === "union") for (const schema of this.list) try {
		Schema.resolve(value, schema, {});
		return schema.simplify(value);
	} catch {}
	return value;
};
Schema.prototype.toString = function toString(inline) {
	return formatters[this.type]?.(this, inline) ?? `Schema<${this.type}>`;
};
Schema.prototype.role = function role(role, extra) {
	const schema = Schema(this);
	schema.meta = {
		...schema.meta,
		role,
		extra
	};
	return schema;
};
for (const key of [
	"default",
	"link",
	"comment",
	"description",
	"max",
	"min",
	"step"
]) Object.assign(Schema.prototype, { [key](value) {
	const schema = Schema(this);
	schema.meta = {
		...schema.meta,
		[key]: value
	};
	return schema;
} });
Schema.prototype.volatile = function volatile() {
	if (this.meta.volatile) throw new TypeError("volatile schema is already wrapped");
	return this.extra("volatile", true);
};
const resolvers = {};
const checkedVolatile = Symbol("checked-volatile-schema");
function validateVolatileSchema(schema, path = [], blocked = false, seen = /* @__PURE__ */ new Map()) {
	const states = seen.get(schema) ?? /* @__PURE__ */ new Set();
	if (states.has(blocked)) return;
	states.add(blocked);
	seen.set(schema, states);
	if (schema.meta?.volatile && blocked) throw new ValidationError("volatile fields require a fixed object path without an enclosing volatile field", { path });
	const nested = blocked || !!schema.meta?.volatile;
	if (schema.dict) for (const [key, child] of Object.entries(schema.dict)) validateVolatileSchema(child, [...path, key], nested, seen);
	if (schema.sKey) validateVolatileSchema(schema.sKey, [...path, "<key>"], true, seen);
	if (schema.inner && (schema.type !== "lazy" || schema.inner[kSchema])) validateVolatileSchema(schema.inner, [...path, "*"], true, seen);
	if (schema.list) for (let index = 0; index < schema.list.length; index++) validateVolatileSchema(schema.list[index], [...path, String(index)], true, seen);
}
Schema.extend = function extend(type, resolve) {
	resolvers[type] = resolve;
};
Schema.resolve = function resolve(data, schema, options = {}, strict = false) {
	if (!schema) return [data];
	if (!options[checkedVolatile]) {
		validateVolatileSchema(schema, options.path);
		options = {
			...options,
			[checkedVolatile]: true
		};
	}
	if (schema.meta?.volatile) {
		const inner = Schema(schema);
		inner.meta = {
			...schema.meta,
			volatile: false
		};
		const [value, adapted] = Schema.resolve(data, inner, options, strict);
		try {
			return [createVolatile(value), adapted];
		} catch (error) {
			throw new ValidationError(error instanceof Error ? error.message : String(error), options);
		}
	}
	if (options.ignore?.(data, schema)) return [data];
	if (isNullable(data) && schema.type !== "lazy") {
		if (schema.meta.required) throw new ValidationError(`missing required value`, options);
		let current = schema;
		let fallback = schema.meta.default;
		while (current?.type === "intersect" && isNullable(fallback)) {
			current = current.list[0];
			fallback = current?.meta.default;
		}
		if (isNullable(fallback)) return [data];
		data = clone(fallback);
	}
	const callback = resolvers[schema.type];
	if (!callback) throw new ValidationError(`unsupported type "${schema.type}"`, options);
	try {
		return callback(data, schema, options, strict);
	} catch (error) {
		if (!schema.meta.loose) throw error;
		return [schema.meta.default];
	}
};
Schema.from = function from(source) {
	if (isNullable(source)) return Schema.any();
	else if ([
		"string",
		"number",
		"boolean"
	].includes(typeof source)) return Schema.const(source).required();
	else if (source[kSchema]) return source;
	else if (typeof source === "function") switch (source) {
		case String: return Schema.string().required();
		case Number: return Schema.number().required();
		case Boolean: return Schema.boolean().required();
		case Function: return Schema.function().required();
		default: return Schema.is(source).required();
	}
	else throw new TypeError(`cannot infer schema from ${source}`);
};
Schema.lazy = function lazy(builder) {
	const toJSON = () => {
		if (!schema.inner[kSchema]) {
			schema.inner = schema.builder();
			schema.inner.meta = {
				...schema.meta,
				...schema.inner.meta
			};
		}
		return schema.inner.toJSON();
	};
	const schema = new Schema({
		type: "lazy",
		builder,
		inner: { toJSON }
	});
	return schema;
};
Schema.natural = function natural() {
	return Schema.number().step(1).min(0);
};
Schema.percent = function percent() {
	return Schema.number().step(.01).min(0).max(1).role("slider");
};
Schema.date = function date() {
	return Schema.union([Schema.is(Date), Schema.transform(Schema.string().role("datetime"), (value, options) => {
		const date = new Date(value);
		if (isNaN(+date)) throw new ValidationError(`invalid date "${value}"`, options);
		return date;
	}, true)]);
};
Schema.regExp = function regExp(flag = "") {
	return Schema.union([Schema.is(RegExp), Schema.transform(Schema.string().role("regexp", { flag }), (value, options) => {
		try {
			return new RegExp(value, flag);
		} catch (e) {
			throw new ValidationError(e.message, options);
		}
	}, true)]);
};
Schema.arrayBuffer = function arrayBuffer(encoding) {
	return Schema.union([
		Schema.is(ArrayBuffer),
		Schema.is(SharedArrayBuffer),
		Schema.transform(Schema.any(), (value, options) => {
			if (Binary.isSource(value)) return Binary.fromSource(value);
			throw new ValidationError(`expected ArrayBufferSource but got ${value}`, options);
		}, true),
		...encoding ? [Schema.transform(Schema.string(), (value, options) => {
			try {
				return encoding === "base64" ? Binary.fromBase64(value) : Binary.fromHex(value);
			} catch (e) {
				throw new ValidationError(e.message, options);
			}
		}, true)] : []
	]);
};
Schema.extend("lazy", (data, schema, options, strict) => {
	if (!schema.inner[kSchema]) {
		schema.inner = schema.builder();
		schema.inner.meta = {
			...schema.meta,
			...schema.inner.meta
		};
		validateVolatileSchema(schema.inner, options.path, true);
	}
	return Schema.resolve(data, schema.inner, options, strict);
});
Schema.extend("any", (data) => {
	return [data];
});
Schema.extend("never", (data, _, options) => {
	throw new ValidationError(`expected nullable but got ${data}`, options);
});
Schema.extend("const", (data, { value }, options) => {
	if (deepEqual(data, value)) return [value];
	throw new ValidationError(`expected ${value} but got ${data}`, options);
});
function checkWithinRange(data, meta, description, options, skipMin = false) {
	const { max = Infinity, min = -Infinity } = meta;
	if (data > max) throw new ValidationError(`expected ${description} <= ${max} but got ${data}`, options);
	if (data < min && !skipMin) throw new ValidationError(`expected ${description} >= ${min} but got ${data}`, options);
}
Schema.extend("string", (data, { meta }, options) => {
	if (typeof data !== "string") throw new ValidationError(`expected string but got ${data}`, options);
	if (meta.pattern) {
		const regexp = new RegExp(meta.pattern.source, meta.pattern.flags);
		if (!regexp.test(data)) throw new ValidationError(`expect string to match regexp ${regexp}`, options);
	}
	checkWithinRange(data.length, meta, "string length", options);
	return [data];
});
function decimalShift(data, digits) {
	const str = data.toString();
	if (str.includes("e")) return data * Math.pow(10, digits);
	const index = str.indexOf(".");
	if (index === -1) return data * Math.pow(10, digits);
	const frac = str.slice(index + 1);
	const integer = str.slice(0, index);
	if (frac.length <= digits) return +(integer + frac.padEnd(digits, "0"));
	return +(integer + frac.slice(0, digits) + "." + frac.slice(digits));
}
function isMultipleOf(data, min, step) {
	step = Math.abs(step);
	if (!/^\d+\.\d+$/.test(step.toString())) return (data - min) % step === 0;
	const index = step.toString().indexOf(".");
	const digits = step.toString().slice(index + 1).length;
	return Math.abs(decimalShift(data, digits) - decimalShift(min, digits)) % decimalShift(step, digits) === 0;
}
Schema.extend("number", (data, { meta }, options) => {
	if (typeof data !== "number") throw new ValidationError(`expected number but got ${data}`, options);
	checkWithinRange(data, meta, "number", options);
	const { step } = meta;
	if (step && !isMultipleOf(data, meta.min ?? 0, step)) throw new ValidationError(`expected number multiple of ${step} but got ${data}`, options);
	return [data];
});
Schema.extend("boolean", (data, _, options) => {
	if (typeof data === "boolean") return [data];
	throw new ValidationError(`expected boolean but got ${data}`, options);
});
Schema.extend("bitset", (data, { bits, meta }, options) => {
	let value = 0, keys = [];
	if (typeof data === "number") {
		value = data;
		for (const key in bits) if (data & bits[key]) keys.push(key);
	} else if (Array.isArray(data)) {
		keys = data;
		for (const key of keys) {
			if (typeof key !== "string") throw new ValidationError(`expected string but got ${key}`, options);
			if (key in bits) value |= bits[key];
		}
	} else throw new ValidationError(`expected number or array but got ${data}`, options);
	if (value === meta.default) return [value];
	return [value, keys];
});
Schema.extend("function", (data, _, options) => {
	if (typeof data === "function") return [data];
	throw new ValidationError(`expected function but got ${data}`, options);
});
Schema.extend("is", (data, { constructor }, options) => {
	if (typeof constructor === "function") {
		if (data instanceof constructor) return [data];
		throw new ValidationError(`expected ${constructor.name} but got ${data}`, options);
	} else {
		if (isNullable(data)) throw new ValidationError(`expected ${constructor} but got ${data}`, options);
		let prototype = Object.getPrototypeOf(data);
		while (prototype) {
			if (prototype.constructor?.name === constructor) return [data];
			prototype = Object.getPrototypeOf(prototype);
		}
		throw new ValidationError(`expected ${constructor} but got ${data}`, options);
	}
});
function property(data, key, schema, options) {
	try {
		const [value, adapted] = Schema.resolve(data[key], schema, {
			...options,
			path: [...options.path || [], key]
		});
		if (adapted !== void 0) data[key] = adapted;
		return value;
	} catch (e) {
		if (!options?.autofix) throw e;
		delete data[key];
		return schema.meta.volatile ? createVolatile(schema.meta.default) : schema.meta.default;
	}
}
Schema.extend("array", (data, { inner, meta }, options) => {
	if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options);
	checkWithinRange(data.length, meta, "array length", options, !isNullable(inner.meta.default));
	return [data.map((_, index) => property(data, index, inner, options))];
});
Schema.extend("dict", (data, { inner, sKey }, options, strict) => {
	if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options);
	const result = {};
	for (const key in data) {
		let rKey;
		try {
			rKey = Schema.resolve(key, sKey, options)[0];
		} catch (error) {
			if (strict) continue;
			throw error;
		}
		result[rKey] = property(data, key, inner, options);
		data[rKey] = data[key];
		if (key !== rKey) delete data[key];
	}
	return [result];
});
Schema.extend("tuple", (data, { list }, options, strict) => {
	if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options);
	const result = list.map((inner, index) => property(data, index, inner, options));
	if (strict) return [result];
	result.push(...data.slice(list.length));
	return [result];
});
function merge(result, data) {
	for (const key in data) {
		if (key in result) continue;
		result[key] = data[key];
	}
}
Schema.extend("object", (data, { dict }, options, strict) => {
	if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options);
	const result = {};
	for (const key in dict) {
		const value = property(data, key, dict[key], options);
		if (!isNullable(value) || key in data) result[key] = value;
	}
	if (!strict) merge(result, data);
	return [result];
});
Schema.extend("union", (data, { list, toString }, options, strict) => {
	const messages = [];
	for (const inner of list) try {
		return Schema.resolve(data, inner, options, strict);
	} catch (error) {
		messages.push(error);
	}
	throw new ValidationError(`expected ${toString()} but got ${JSON.stringify(data)}`, options);
});
Schema.extend("intersect", (data, { list, toString }, options, strict) => {
	if (!list.length) return [data];
	let result;
	for (const inner of list) {
		const value = Schema.resolve(data, inner, options, true)[0];
		if (isNullable(value)) continue;
		if (isNullable(result)) result = value;
		else if (typeof result !== typeof value) throw new ValidationError(`expected ${toString()} but got ${JSON.stringify(data)}`, options);
		else if (typeof value === "object") merge(result ??= {}, value);
		else if (result !== value) throw new ValidationError(`expected ${toString()} but got ${JSON.stringify(data)}`, options);
	}
	if (!strict && isPlainObject(data)) merge(result, data);
	return [result];
});
Schema.extend("transform", (data, { inner, callback, preserve }, options) => {
	const [result, adapted = data] = Schema.resolve(data, inner, options, true);
	if (preserve) return [callback(result)];
	else return [callback(result), callback(adapted)];
});
const formatters = {};
function defineMethod(name, keys, format) {
	formatters[name] = format;
	Object.assign(Schema, { [name](...args) {
		const schema = new Schema({ type: name });
		keys.forEach((key, index) => {
			switch (key) {
				case "sKey":
					schema.sKey = args[index] ?? Schema.string();
					break;
				case "inner":
					schema.inner = Schema.from(args[index]);
					break;
				case "list":
					schema.list = args[index].map(Schema.from);
					break;
				case "dict":
					schema.dict = mapValues(args[index], Schema.from);
					break;
				case "bits":
					schema.bits = {};
					for (const key in args[index]) {
						if (typeof args[index][key] !== "number") continue;
						schema.bits[key] = args[index][key];
					}
					break;
				case "callback": {
					const callback = schema.callback = args[index];
					callback["toJSON"] ||= () => callback.toString();
					break;
				}
				case "constructor": {
					const constructor = schema.constructor = args[index];
					if (typeof constructor === "function") constructor["toJSON"] ||= () => constructor["name"];
					break;
				}
				default: schema[key] = args[index];
			}
		});
		if (name === "object" || name === "dict") schema.meta.default = {};
		else if (name === "array" || name === "tuple") schema.meta.default = [];
		else if (name === "bitset") schema.meta.default = 0;
		return schema;
	} });
}
defineMethod("is", ["constructor"], ({ constructor }) => {
	if (typeof constructor === "function") return constructor.name;
	else return constructor;
});
defineMethod("any", [], () => "any");
defineMethod("never", [], () => "never");
defineMethod("const", ["value"], ({ value }) => typeof value === "string" ? JSON.stringify(value) : value);
defineMethod("string", [], () => "string");
defineMethod("number", [], () => "number");
defineMethod("boolean", [], () => "boolean");
defineMethod("bitset", ["bits"], () => "bitset");
defineMethod("function", [], () => "function");
defineMethod("array", ["inner"], ({ inner }) => `${inner.toString(true)}[]`);
defineMethod("dict", ["inner", "sKey"], ({ inner, sKey }) => `{ [key: ${sKey.toString()}]: ${inner.toString()} }`);
defineMethod("tuple", ["list"], ({ list }) => `[${list.map((inner) => inner.toString()).join(", ")}]`);
defineMethod("object", ["dict"], ({ dict }) => {
	if (Object.keys(dict).length === 0) return "{}";
	return `{ ${Object.entries(dict).map(([key, inner]) => {
		return `${key}${inner.meta.required ? "" : "?"}: ${inner.toString()}`;
	}).join(", ")} }`;
});
defineMethod("union", ["list"], ({ list }, inline) => {
	const result = list.map(({ toString: format }) => format()).join(" | ");
	return inline ? `(${result})` : result;
});
defineMethod("intersect", ["list"], ({ list }) => {
	return `${list.map((inner) => inner.toString(true)).join(" & ")}`;
});
defineMethod("transform", [
	"inner",
	"callback",
	"preserve"
], ({ inner }, isInner) => inner.toString(isInner));
//#endregion
//#region src/config.ts
/**
* Bigbear extension deployment config: the values the Plugins settings page
* edits, and the derived environment injection. Fields are `volatile()` so the
* settings pipeline projects them into the live form and a saved override
* reloads this row without a restart; the loader then hands {@link apply} live
* references, which {@link plainConfig} unwraps once per generation.
*
* Field names are the settings page's flat form fields and must stay top-level:
* the shared configuration form binds one field per top-level config key.
*
* Derived values are written into the host process environment for the
* extension's own fiber lifetime, so every model shell call inherits them and
* the toolkit CLIs read them ahead of their optional project `.env` files
* (python-dotenv loads with override=False).
*/
/** Runtime config schema served to the config editor and the settings page. */
const Config = Schema.object({
	toolkitDir: Schema.string().volatile(),
	gatewayApiKey: Schema.string().volatile(),
	gatewayBaseUrl: Schema.string().volatile(),
	runnerModel: Schema.string().volatile(),
	webModel: Schema.string().volatile(),
	androidModel: Schema.string().volatile(),
	visionModel: Schema.string().volatile(),
	enableMcp: Schema.boolean().volatile()
});
/** Unwrap one field's live reference into its current trimmed value. */
function text(value) {
	const raw = isVolatile(value) ? value.get() : value;
	if (typeof raw !== "string") return void 0;
	const trimmed = raw.trim();
	return trimmed === "" ? void 0 : trimmed;
}
/** Read one volatile boolean; only an explicit `true` counts. */
function flag(value) {
	return (isVolatile(value) ? value.get() : value) === true;
}
/** Read the row config into plain trimmed values for one apply generation. */
function plainConfig(config) {
	return {
		toolkitDir: text(config.toolkitDir),
		gatewayApiKey: text(config.gatewayApiKey),
		gatewayBaseUrl: text(config.gatewayBaseUrl),
		runnerModel: text(config.runnerModel),
		webModel: text(config.webModel),
		androidModel: text(config.androidModel),
		visionModel: text(config.visionModel),
		enableMcp: flag(config.enableMcp)
	};
}
/**
* Derive the environment injection from the config. Every group receives the
* shared gateway key/URL, so one gateway fills every CLI; values stay absent
* when the config leaves them unset. Names mirror exactly what the toolkit
* CLIs read (vision analysis is `WEB_VISION_*` for record CLIs and
* `DEVICE_VISION_*` for the device CLI — never a bare `VISION_*`).
* @param config - plain extension config.
* @returns assignments sorted by variable name.
*/
function deriveEnv(config) {
	const groups = [
		["AGENT_AI", config.runnerModel],
		["WEB_AUTOMATION_AI", config.webModel],
		["ANDROID_AI", config.androidModel]
	];
	const assignments = [];
	if (config.toolkitDir !== void 0) assignments.push(["BIGBEAR_TOOLKIT_DIR", config.toolkitDir]);
	for (const [prefix, model] of groups) {
		if (config.gatewayApiKey !== void 0) assignments.push([`${prefix}_API_KEY`, config.gatewayApiKey]);
		if (config.gatewayBaseUrl !== void 0) assignments.push([`${prefix}_BASE_URL`, config.gatewayBaseUrl]);
		if (model !== void 0) assignments.push([`${prefix}_MODEL`, model]);
	}
	for (const prefix of ["WEB_VISION", "DEVICE_VISION"]) {
		if (config.gatewayApiKey !== void 0) assignments.push([`${prefix}_API_KEY`, config.gatewayApiKey]);
		if (config.gatewayBaseUrl !== void 0) assignments.push([`${prefix}_BASE_URL`, config.gatewayBaseUrl]);
		if (config.visionModel !== void 0) assignments.push([`${prefix}_MODEL`, config.visionModel]);
	}
	return assignments.sort(([left], [right]) => left.localeCompare(right));
}
//#endregion
//#region src/ledger-tool.ts
/**
* The `bigbear_ledger` host tool: typed access to the bigbear chain ledger
* (init/show/next/start/check/advance) without shell round-trips.
*
* The Python script under the toolkit's `bigbear-chain-ledger` skill stays the
* kernel — per-chain state files, O_EXCL locking, and gate checking already
* live there and are shared with the optional MCP server. This tool only
* resolves a Python interpreter (workspace venv first), spawns the script, and
* projects its process outcome onto the model-facing result. The definition is
* a plain object matching the host `ctx.tools.register` contract, keeping this
* extension free of build-time harness imports.
*/
/** Ledger actions the tool exposes; each maps to one ledger.py subcommand. */
const ACTIONS$2 = [
	"init",
	"show",
	"next",
	"start",
	"check",
	"advance"
];
/** Bigbear chain identifiers; `init` requires one, other actions may omit it. */
const CHAINS = [
	"api",
	"web",
	"app"
];
/** Upper bound for one ledger invocation; gate globs over large trees stay well under it. */
const LEDGER_TIMEOUT_MS = 6e4;
/**
* Resolve the Python interpreter that runs the ledger kernel. The workspace
* venv wins (its site-packages carry PyYAML for the YAML gates); system
* interpreters are the fallback for pre-bootstrap sessions.
* @param projectDir - absolute project root containing `.venv-bigbear`.
* @returns interpreter argv[0]; throws when nothing usable is present.
*/
function resolveLedgerPython(projectDir) {
	const venvPython = process.platform === "win32" ? join(projectDir, ".venv-bigbear", "Scripts", "python.exe") : join(projectDir, ".venv-bigbear", "bin", "python");
	if (existsSync(venvPython)) return venvPython;
	for (const candidate of ["python3", "python"]) if (existsSync(candidate)) return candidate;
	throw new Error("bigbear_ledger: 没有可用的 Python 解释器（工作区 .venv-bigbear 不存在且 PATH 无 python）。先运行 bigbear-env-bootstrap 的 provision.py 建立工作区环境");
}
/**
* Validate one action's required parameters beyond the JSON-schema enums.
* @param args - parsed tool arguments.
* @returns human-readable violation list; empty when the call is well-formed.
*/
function validateLedgerArgs(args) {
	const problems = [];
	if (args.action === "init" && args.chain === void 0) problems.push("init 需要 chain（api|web|app）");
	if ((args.action === "start" || args.action === "check" || args.action === "advance") && !args.step) problems.push(`${args.action} 需要 step（步骤 id）`);
	if (args.action === "advance" && args.status === void 0) problems.push("advance 需要 status（done|failed）");
	return problems;
}
/**
* Build the ledger argv for one action against the toolkit kernel script.
* @param scriptPath - absolute ledger.py path inside the toolkit skill tree.
* @param args - validated tool arguments.
* @returns complete child argv.
*/
function buildLedgerArgv(scriptPath, args) {
	const argv = [
		scriptPath,
		args.action,
		"--project-dir",
		args.project_dir
	];
	if (args.chain !== void 0) argv.push("--chain", args.chain);
	if (args.step !== void 0) argv.push("--step", args.step);
	if (args.status !== void 0) argv.push("--status", args.status);
	for (const artifact of args.artifacts ?? []) argv.push("--artifact", artifact);
	if (args.note !== void 0 && args.note !== "") argv.push("--note", args.note);
	if (args.force === true) argv.push("--force");
	return argv;
}
/**
* Run one ledger action and project its outcome. Exit code 2 is a normal
* gate/parameter failure the model must read and react to, so it resolves as
* `ok: false` instead of throwing; only a missing interpreter or a spawn
* failure throws.
* @param scriptPath - absolute ledger.py path.
* @param args - validated tool arguments.
* @param signal - host cancellation signal forwarded to the child.
* @returns structured process outcome.
*/
async function runLedger(scriptPath, args, signal) {
	const python = resolveLedgerPython(args.project_dir);
	const argv = buildLedgerArgv(scriptPath, args);
	return await new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(python, argv, {
			cwd: args.project_dir,
			env: {
				...process.env,
				PYTHONIOENCODING: "utf-8",
				PYTHONUTF8: "1"
			},
			windowsHide: true
		});
		let stdout = "";
		let stderr = "";
		let settled = false;
		const timer = setTimeout(() => child.kill("SIGKILL"), LEDGER_TIMEOUT_MS);
		const abort = () => child.kill("SIGKILL");
		signal?.addEventListener("abort", abort, { once: true });
		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			rejectPromise(/* @__PURE__ */ new Error(`bigbear_ledger: 无法启动 ${python}: ${error.message}`));
		});
		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			resolvePromise({
				ok: code === 0,
				action: args.action,
				exit_code: code ?? -1,
				output: stdout.slice(-4e3),
				error: stderr.slice(-4e3)
			});
		});
	});
}
const TOOL_PARAMETERS$2 = {
	type: "object",
	additionalProperties: false,
	required: ["action", "project_dir"],
	properties: {
		action: {
			type: "string",
			enum: [...ACTIONS$2],
			description: "init 建账 | show 全表 | next 下一个待办 | start 标记进行中 | check 跑门禁 | advance 推进步骤"
		},
		project_dir: {
			type: "string",
			description: "项目根绝对路径（账本与 AI-* 产物所在目录）"
		},
		chain: {
			type: "string",
			enum: [...CHAINS],
			description: "链；init 必填，其余动作在多链账本并存时必填，省略则自动定位唯一账本"
		},
		step: {
			type: "string",
			description: "步骤 id（start/check/advance 必填），如 record / plan / execute"
		},
		status: {
			type: "string",
			enum: ["done", "failed"],
			description: "advance 的目标状态；done 必须先过门禁（--force 显式豁免留痕）"
		},
		artifacts: {
			type: "array",
			items: { type: "string" },
			description: "advance 时登记的产物相对路径（可多条）"
		},
		note: {
			type: "string",
			description: "advance 时附注的一句话结论"
		},
		force: {
			type: "boolean",
			description: "advance 豁免门禁（账本留痕），默认 false"
		}
	}
};
const TOOL_OUTPUT_SCHEMA$2 = {
	type: "object",
	additionalProperties: false,
	required: [
		"ok",
		"action",
		"exit_code",
		"output",
		"error"
	],
	properties: {
		ok: { type: "boolean" },
		action: { type: "string" },
		exit_code: { type: "integer" },
		output: { type: "string" },
		error: { type: "string" }
	}
};
/**
* Assemble the `bigbear_ledger` tool definition against one resolved toolkit.
* @param skillDir - toolkit skill directory (the ledger kernel lives under it).
* @returns registry-ready tool definition.
*/
function buildLedgerTool(skillDir) {
	const scriptPath = join(skillDir, "bigbear-chain-ledger", "scripts", "ledger.py");
	return {
		name: "bigbear_ledger",
		description: "大熊链路账本：查询与推进 API/Web/APP 自动化链路的带门禁步骤台账（record→…→report）。状态按链分文件（AI-项目状态.<chain>.json），写操作自带锁；advance 到 done 会先校验该步产物门禁。取代旧的 python ledger.py 命令行调用。",
		parameters: TOOL_PARAMETERS$2,
		output: {
			schema: TOOL_OUTPUT_SCHEMA$2,
			render(_args, value) {
				const result = value;
				return [{
					type: "text",
					text: `${result.ok ? `账本 ${result.action} 完成` : `账本 ${result.action} 未过（exit ${result.exit_code}）`}\n${result.output.trim().slice(-1500)}${result.error.trim() !== "" ? `\n[stderr] ${result.error.trim().slice(-400)}` : ""}`
				}];
			}
		},
		async execute(rawArgs, exec) {
			const args = rawArgs;
			const problems = validateLedgerArgs(args);
			if (problems.length > 0) throw new Error(`bigbear_ledger 参数不完整: ${problems.join("；")}`);
			return await runLedger(scriptPath, args, exec.signal);
		},
		presentCall(args) {
			return {
				card: "generic",
				title: `大熊账本 · ${typeof args.action === "string" ? args.action : "?"}`,
				kind: "other",
				rawInput: args
			};
		},
		timeoutMs: LEDGER_TIMEOUT_MS
	};
}
//#endregion
//#region src/browser-tool.ts
/**
* The `bigbear_browser` host tool: AI-vision browser driving through the
* toolkit's `bigbear-web-cli` without shell round-trips.
*
* The Python CLI stays the kernel — browser resolution, CDP lifecycle, AI
* element location, and the doctor diagnostics all live there. This tool only
* resolves the CLI executable from the workspace venv, maps one typed action
* onto its argv, and projects the process outcome onto the model-facing
* result. The definition is a plain object matching the host
* `ctx.tools.register` contract, keeping this extension free of build-time
* harness imports.
*/
/** Browser tool actions; each maps to one bigbear-web-cli subcommand. */
const ACTIONS$1 = [
	"start",
	"navigate",
	"click",
	"input",
	"scroll",
	"screenshot",
	"batch",
	"get",
	"close",
	"kill",
	"doctor"
];
/** Actions that must not run concurrently with a different CDP port… documented via the port param. */
const DEFAULT_PORT = 9300;
/** AI-vision actions call the gateway; plain driving actions finish far earlier. */
const BROWSER_TIMEOUT_MS = 24e4;
/**
* Resolve the workspace `bigbear-web-cli` executable. Provisioned venvs place
* the console script under `Scripts`/`bin` exactly like the ledger venv python.
* @param projectDir - absolute project root containing `.venv-bigbear`.
* @returns executable path; throws when the workspace is not provisioned.
*/
function resolveBrowserCli(projectDir) {
	const exe = process.platform === "win32" ? join(projectDir, ".venv-bigbear", "Scripts", "bigbear-web-cli.exe") : join(projectDir, ".venv-bigbear", "bin", "bigbear-web-cli");
	if (existsSync(exe)) return exe;
	throw new Error("bigbear_browser: 工作区没有 bigbear-web-cli（.venv-bigbear 未部署）。先按 bigbear-env-bootstrap 技能运行 provision.py --apps \"web-record,web-cli,test-runner\" --playwright");
}
/**
* Validate one action's required parameters beyond the JSON-schema enums.
* @param args - parsed tool arguments.
* @returns human-readable violation list; empty when the call is well-formed.
*/
function validateBrowserArgs(args) {
	const problems = [];
	if (args.action === "navigate" && !args.url) problems.push("navigate 需要 url");
	if (args.action === "click" && !args.element) problems.push("click 需要 element（元素描述）");
	if (args.action === "input" && (!args.element || args.text === void 0)) problems.push("input 需要 element + text");
	if (args.action === "scroll" && !args.direction) problems.push("scroll 需要 direction（up|down|left|right）");
	if (args.action === "screenshot" && !args.output) problems.push("screenshot 需要 output（保存路径）");
	if (args.action === "batch" && (!args.instructions || args.instructions.length === 0)) problems.push("batch 需要 instructions（[\"click 描述\", \"input 描述::值\", ...]）");
	if (args.action === "get" && !args.description) problems.push("get 需要 description（区域描述）");
	return problems;
}
/**
* Build the web-cli argv for one action. Global `--port` precedes the
* subcommand so every call stays pinned to its Flow's CDP port.
* @param exe - resolved bigbear-web-cli executable.
* @param args - validated tool arguments.
* @returns complete child argv.
*/
function buildBrowserArgv(exe, args) {
	const argv = [
		exe,
		"--port",
		String(args.port ?? DEFAULT_PORT)
	];
	switch (args.action) {
		case "start":
			argv.push("start");
			if (args.user_data_dir) argv.push("--user-data-dir", args.user_data_dir);
			break;
		case "navigate":
			argv.push("navigate", args.url ?? "");
			break;
		case "click":
			argv.push("click", args.element ?? "");
			if (args.enhanced) argv.push("--enhanced", args.enhanced);
			break;
		case "input":
			argv.push("input", args.element ?? "", args.text ?? "");
			if (args.enhanced) argv.push("--enhanced", args.enhanced);
			break;
		case "scroll":
			argv.push("scroll", args.direction ?? "down");
			if (args.region) argv.push("--region", args.region);
			if (args.count !== void 0) argv.push("--count", String(args.count));
			break;
		case "screenshot":
			argv.push("screenshot", args.output ?? "");
			break;
		case "batch":
			argv.push("batch", ...args.instructions ?? []);
			break;
		case "get":
			argv.push("get", args.description ?? "");
			break;
		case "close":
			argv.push("close");
			break;
		case "kill":
			argv.push("kill");
			break;
		case "doctor":
			argv.push("doctor");
			if (args.no_launch === true) argv.push("--no-launch");
			break;
	}
	return argv;
}
/**
* Run one browser action and project its outcome. Nonzero exit is a normal
* failure the model must read (doctor findings, AI location miss), so it
* resolves as `ok: false` instead of throwing; only a missing CLI or a spawn
* failure throws.
* @param exe - resolved bigbear-web-cli executable.
* @param args - validated tool arguments.
* @param signal - host cancellation signal forwarded to the child.
* @returns structured process outcome.
*/
async function runBrowser(exe, args, signal) {
	const argv = [...buildBrowserArgv(exe, args)];
	const command = argv[0];
	return await new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(command, argv.slice(1), {
			cwd: args.project_dir,
			env: {
				...process.env,
				PYTHONIOENCODING: "utf-8",
				PYTHONUTF8: "1"
			},
			windowsHide: true
		});
		let stdout = "";
		let stderr = "";
		let settled = false;
		const timer = setTimeout(() => child.kill("SIGKILL"), BROWSER_TIMEOUT_MS);
		const abort = () => child.kill("SIGKILL");
		signal?.addEventListener("abort", abort, { once: true });
		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			rejectPromise(/* @__PURE__ */ new Error(`bigbear_browser: 无法启动 ${command}: ${error.message}`));
		});
		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			resolvePromise({
				ok: code === 0,
				action: args.action,
				exit_code: code ?? -1,
				output: stdout.slice(-4e3),
				error: stderr.slice(-4e3)
			});
		});
	});
}
const TOOL_PARAMETERS$1 = {
	type: "object",
	additionalProperties: false,
	required: ["action", "project_dir"],
	properties: {
		action: {
			type: "string",
			enum: [...ACTIONS$1],
			description: "start 连接/启动浏览器 | navigate 打开网址 | click AI点击元素 | input AI输入文本 | scroll 滚动 | screenshot 截图 | batch 批量并行操作 | get 读取区域内容 | close 关页面 | kill 按端口清理残留浏览器进程 | doctor 环境体检"
		},
		project_dir: {
			type: "string",
			description: "项目工作区根绝对路径（内含 .venv-bigbear）"
		},
		port: {
			type: "integer",
			description: "CDP 端口，默认 9300；并行 Flow 必须各用独占端口（如 9300+flow序号×10）"
		},
		url: {
			type: "string",
			description: "navigate 的目标网址"
		},
		element: {
			type: "string",
			description: "click/input 的元素自然语言描述"
		},
		text: {
			type: "string",
			description: "input 要输入的文本"
		},
		direction: {
			type: "string",
			enum: [
				"up",
				"down",
				"left",
				"right"
			],
			description: "scroll 的方向"
		},
		count: {
			type: "integer",
			description: "scroll 的滚动次数，默认 1"
		},
		region: {
			type: "string",
			description: "scroll 的区域描述，AI 识别后聚焦滚动"
		},
		enhanced: {
			type: "string",
			description: "click/input 的元素查找加强说明"
		},
		description: {
			type: "string",
			description: "get 的区域描述，如\"标题下方的正文\""
		},
		instructions: {
			type: "array",
			items: { type: "string" },
			description: "batch 的指令列表，格式 \"click 描述\" 或 \"input 描述::值\""
		},
		output: {
			type: "string",
			description: "screenshot 的保存路径"
		},
		no_launch: {
			type: "boolean",
			description: "doctor 跳过实启验证，只查配置与端口"
		},
		user_data_dir: {
			type: "string",
			description: "start 的独立用户数据目录（保持登录态）"
		}
	}
};
const TOOL_OUTPUT_SCHEMA$1 = {
	type: "object",
	additionalProperties: false,
	required: [
		"ok",
		"action",
		"exit_code",
		"output",
		"error"
	],
	properties: {
		ok: { type: "boolean" },
		action: { type: "string" },
		exit_code: { type: "integer" },
		output: { type: "string" },
		error: { type: "string" }
	}
};
/**
* Assemble the `bigbear_browser` tool definition.
* @returns registry-ready tool definition.
*/
function buildBrowserTool() {
	return {
		name: "bigbear_browser",
		description: "大熊 AI 视觉浏览器：连接/驱动工作区浏览器完成网页操作与读取（打开网址、按描述点击/输入、滚动、截图、批量操作、读取区域内容）。动作经 bigbear-web-cli 执行，可执行文件由工作区环境清单解析。取代旧的 bigbear-web-cli 命令行调用；收尾清理用 action=kill。",
		parameters: TOOL_PARAMETERS$1,
		output: {
			schema: TOOL_OUTPUT_SCHEMA$1,
			render(_args, value) {
				const result = value;
				return [{
					type: "text",
					text: `${result.ok ? `浏览器 ${result.action} 完成` : `浏览器 ${result.action} 未过（exit ${result.exit_code}）`}\n${result.output.trim().slice(-1500)}${result.error.trim() !== "" ? `\n[stderr] ${result.error.trim().slice(-400)}` : ""}`
				}];
			}
		},
		async execute(rawArgs, exec) {
			const args = rawArgs;
			const problems = validateBrowserArgs(args);
			if (problems.length > 0) throw new Error(`bigbear_browser 参数不完整: ${problems.join("；")}`);
			return await runBrowser(resolveBrowserCli(args.project_dir), args, exec.signal);
		},
		presentCall(args) {
			return {
				card: "generic",
				title: `大熊浏览器 · ${typeof args.action === "string" ? args.action : "?"}`,
				kind: "other",
				rawInput: args
			};
		},
		timeoutMs: BROWSER_TIMEOUT_MS
	};
}
//#endregion
//#region src/runner-tool.ts
/**
* The `bigbear_runner` host tool: background test-plan execution and progress
* queries through the toolkit's `bigbear-test-runner` without shell
* round-trips.
*
* Only `submit`/`status` are exposed on purpose: full plans run for tens of
* minutes, so synchronous execution would burn the session turn and die with
* the host process — the personas' turn contract already mandates the
* submit-then-poll discipline. The toolkit CLI stays the kernel; this tool
* resolves the workspace executable, injects the plugin-resolved skills dir,
* and projects the process outcome onto the model-facing result.
*/
/** Runner actions; `execute` is deliberately absent (must run detached). */
const ACTIONS = ["submit", "status"];
/** Submit returns immediately; status reads a run directory. */
const RUNNER_TIMEOUT_MS = 12e4;
/**
* Resolve the workspace `bigbear-test-runner` executable.
* @param projectDir - absolute project root containing `.venv-bigbear`.
* @returns executable path; throws when the workspace is not provisioned.
*/
function resolveRunnerCli(projectDir) {
	const exe = process.platform === "win32" ? join(projectDir, ".venv-bigbear", "Scripts", "bigbear-test-runner.exe") : join(projectDir, ".venv-bigbear", "bin", "bigbear-test-runner");
	if (existsSync(exe)) return exe;
	throw new Error("bigbear_runner: 工作区没有 bigbear-test-runner（.venv-bigbear 未部署）。先按 bigbear-env-bootstrap 技能运行 provision.py --apps \"test-runner\"");
}
/**
* Build the runner argv for one action. `--skills-dir` is injected from the
* plugin-resolved toolkit directory so callers never spell it out; submit
* also pins `--debug` for complete run logs.
* @param exe - resolved bigbear-test-runner executable.
* @param args - validated tool arguments.
* @param skillsDir - toolkit skills dir injected by the plugin.
* @returns complete child argv.
*/
function buildRunnerArgv(exe, args, skillsDir) {
	const argv = [
		exe,
		"--project-dir",
		args.project_dir,
		"--plan-id",
		args.plan_id
	];
	if (skillsDir !== "") argv.push("--skills-dir", skillsDir);
	if (args.action === "submit") {
		argv.push("--submit", "--debug");
		if (args.workers !== void 0) argv.push("--workers", String(args.workers));
		if (args.system_prompt) argv.push("--system-prompt", args.system_prompt);
	}
	if (args.action === "status") argv.push("--status");
	return argv;
}
/**
* Run one runner action and project its outcome. Nonzero exit is a normal
* failure the model must read (missing run, bad plan id), so it resolves as
* `ok: false` instead of throwing; only a missing CLI or a spawn failure
* throws.
* @param exe - resolved bigbear-test-runner executable.
* @param args - validated tool arguments.
* @param skillsDir - toolkit skills dir injected by the plugin.
* @param signal - host cancellation signal forwarded to the child.
* @returns structured process outcome.
*/
async function runRunner(exe, args, skillsDir, signal) {
	const argv = [...buildRunnerArgv(exe, args, skillsDir)];
	const command = argv[0];
	return await new Promise((resolvePromise, rejectPromise) => {
		const child = spawn(command, argv.slice(1), {
			cwd: args.project_dir,
			env: {
				...process.env,
				PYTHONIOENCODING: "utf-8",
				PYTHONUTF8: "1"
			},
			windowsHide: true
		});
		let stdout = "";
		let stderr = "";
		let settled = false;
		const timer = setTimeout(() => child.kill("SIGKILL"), RUNNER_TIMEOUT_MS);
		const abort = () => child.kill("SIGKILL");
		signal?.addEventListener("abort", abort, { once: true });
		child.stdout.on("data", (chunk) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			rejectPromise(/* @__PURE__ */ new Error(`bigbear_runner: 无法启动 ${command}: ${error.message}`));
		});
		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			resolvePromise({
				ok: code === 0,
				action: args.action,
				exit_code: code ?? -1,
				output: stdout.slice(-4e3),
				error: stderr.slice(-4e3)
			});
		});
	});
}
const TOOL_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	required: [
		"action",
		"project_dir",
		"plan_id"
	],
	properties: {
		action: {
			type: "string",
			enum: [...ACTIONS],
			description: "submit 后台提交执行（立即返回日志与 pid）| status 查询最近一次运行进度"
		},
		project_dir: {
			type: "string",
			description: "项目工作区根绝对路径（内含 AI-自动化测试计划 与 .venv-bigbear）"
		},
		plan_id: {
			type: "string",
			description: "测试计划 ID，对应 AI-自动化测试计划/<plan_id>/meta.yaml"
		},
		workers: {
			type: "integer",
			description: "submit 的 Flow 级并行 worker 数（xdist）；省略则按计划策略执行"
		},
		system_prompt: {
			type: "string",
			description: "submit 追加给执行 agent 的补充约束（如 api 链的 CLI 调用纪律）"
		}
	}
};
const TOOL_OUTPUT_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: [
		"ok",
		"action",
		"exit_code",
		"output",
		"error"
	],
	properties: {
		ok: { type: "boolean" },
		action: { type: "string" },
		exit_code: { type: "integer" },
		output: { type: "string" },
		error: { type: "string" }
	}
};
/**
* Assemble the `bigbear_runner` tool definition.
* @param skillsDir - toolkit skills dir resolved by the plugin at registration.
* @returns registry-ready tool definition.
*/
function buildRunnerTool(skillsDir) {
	return {
		name: "bigbear_runner",
		description: "大熊测试执行器：后台提交测试计划或查询运行进度。submit 立即返回（日志路径与 pid），用 status 轮询到 batch_result.json 出现；task FAIL 只记该 task 并继续，一次执行即全量覆盖。取代旧的 bigbear-test-runner 命令行调用；不支持同步执行——长跑必须后台。",
		parameters: TOOL_PARAMETERS,
		output: {
			schema: TOOL_OUTPUT_SCHEMA,
			render(_args, value) {
				const result = value;
				return [{
					type: "text",
					text: `${result.ok ? `执行器 ${result.action} 完成` : `执行器 ${result.action} 未过（exit ${result.exit_code}）`}\n${result.output.trim().slice(-1500)}${result.error.trim() !== "" ? `\n[stderr] ${result.error.trim().slice(-400)}` : ""}`
				}];
			}
		},
		async execute(rawArgs, exec) {
			const args = rawArgs;
			return await runRunner(resolveRunnerCli(args.project_dir), args, skillsDir, exec.signal);
		},
		presentCall(args) {
			return {
				card: "generic",
				title: `大熊执行器 · ${typeof args.action === "string" ? args.action : "?"}`,
				kind: "other",
				rawInput: args
			};
		},
		timeoutMs: RUNNER_TIMEOUT_MS
	};
}
//#endregion
//#region src/index.ts
/**
* dsh-bigbear-agents — registers the three bigbear-toolkit automation agent
* presets (Web UI / API / Android) with the host dsh-agent-preset-registry and
* injects the deployment's toolkit gateway values into the host process
* environment so model shell calls carry them to the toolkit CLIs.
*
* This package is the single source of truth: the profile mounts it through a
* vendor junction, and nothing is copied to `$DSH_HOME/.agent-presets/`, so
* edits in this repository take effect on the next dsh restart. Persona prose
* lives in `personas/<presetId>.md`; the capability rows shared by every
* preset are declared once in {@link commonPlugins}; the Plugins settings page
* (browser half) edits {@link Config} through the host config editor, whose
* override lands in the profile patch and reloads this row.
*
* The bigbear toolkit ships as the sibling directory
* `extensions/bigbear-toolkit` and is located relative to this module, so the
* repository is relocatable; the config's `toolkitDir` and the
* `BIGBEAR_TOOLKIT_DIR` environment variable override the sibling lookup.
* @module dsh-bigbear-agents
*/
/** Loader namespace name for this plugin row. */
const name = "bigbear-agents";
/**
* Required host services — only `tools`. The ledger tool is this plugin's
* minimal capability and every shipped profile mounts the tools service.
* Presets and shellEnv injection are optional enrichments: the acp profile has
* no agent-preset registry, and declaring it here would park the whole row
* pending forever (observed on the acp profile). Availability is probed in
* {@link apply} instead.
*/
const inject = ["tools"];
/** Directory holding one `*.md` persona per preset id. */
const PERSONAS_DIR = fileURLToPath(new URL("../personas/", import.meta.url));
/**
* Persona placeholder replaced with the resolved skill directory at
* registration time. The placeholder is `{{…}}`-shaped but uppercase, so it
* does not satisfy the strict template's variable-name rule
* (`/^[a-z][a-z0-9_]*$/`); left unreplaced it throws as a malformed prompt
* variable when a prompt builds. Registration guarantees replacement: the
* per-persona validation in {@link apply} plus its `replaceAll` chain, with
* {@link assertNoUnresolvedPlaceholders} as the activation-time backstop.
*/
const SKILL_DIR_PLACEHOLDER = "{{BIGBEAR_SKILL_DIR}}";
/**
* Persona marker spliced with the shared iron-law paragraph from
* {@link IRON_LAWS_PATH} at registration time; same uppercase `{{…}}`-shaped
* contract as {@link SKILL_DIR_PLACEHOLDER}.
*/
const IRON_LAWS_MARKER = "{{BIGBEAR_IRON_LAWS}}";
/** Shared iron-law paragraph spliced into every persona at {@link IRON_LAWS_MARKER}. */
const IRON_LAWS_PATH = join(PERSONAS_DIR, "_shared", "iron-laws.md");
/** Shared turn-contract paragraph spliced at {@link TURN_CONTRACT_MARKER}. */
const TURN_CONTRACT_PATH = join(PERSONAS_DIR, "_shared", "turn-contract.md");
/**
* Turn contract for the chain-agnostic test-mode preset: the chain is decided
* at session time (see the persona's routing section), so this contract
* parameterizes the chain by conversation state instead of a splice placeholder.
*/
const TURN_CONTRACT_TEST_PATH = join(PERSONAS_DIR, "_shared", "turn-contract-test.md");
/** Per-persona marker replaced by the chain-substituted turn contract. */
const TURN_CONTRACT_MARKER = "{{BIGBEAR_TURN_CONTRACT}}";
/** Chain name placeholder inside the shared turn contract, substituted per preset. */
const TURN_CONTRACT_CHAIN_PLACEHOLDER = "{{BIGBEAR_CHAIN}}";
/**
* Prompt variables the agent loop registers (`packages/core/agent-loop`):
* the only `{{…}}` syntax allowed to survive the persona splice into the
* strict prompt template.
*/
const PROMPT_VARIABLES = ["model", "provider"];
/** Historical toolkit location used before the toolkit moved into this repository. */
const LEGACY_TOOLKIT_DIR = "E:/Full-link-load-testing/bigbear-toolkit";
/**
* The bigbear MCP server (ledger / validate_yaml / render_report tools) shipped
* beside the toolkit; {@link Config.enableMcp} gates whether the presets mount
* it through `@deepseek-ai/dsh-mcp-client`.
*/
const MCP_SERVER_PATH = fileURLToPath(new URL("../../bigbear-toolkit/apps/bigbear-mcp-server/server.mjs", import.meta.url));
/**
* Locate the bigbear toolkit's SKILL.md library. Resolution order: the row
* config's `toolkitDir`, then the `BIGBEAR_TOOLKIT_DIR` environment variable,
* then the sibling `extensions/bigbear-toolkit` of this package, then the
* legacy standalone location. A missing toolkit fails activation loudly.
* @param configToolkitDir - toolkit root from the row config.
* @param env - process environment override for tests.
* @returns absolute path of the toolkit skill directory (forward slashes).
*/
async function resolveSkillDir(configToolkitDir = void 0, env = process.env) {
	const candidates = [];
	if (configToolkitDir !== void 0 && configToolkitDir.trim() !== "") candidates.push(resolve(configToolkitDir.trim()));
	const fromEnv = env.BIGBEAR_TOOLKIT_DIR;
	if (fromEnv !== void 0 && fromEnv.trim() !== "") candidates.push(resolve(fromEnv.trim()));
	candidates.push(fileURLToPath(new URL("../../bigbear-toolkit/.claude/skills/", import.meta.url)), join(LEGACY_TOOLKIT_DIR, ".claude", "skills"));
	for (const candidate of candidates) try {
		await access(candidate, constants.R_OK);
		return candidate.replaceAll("\\", "/");
	} catch {}
	throw new Error(`bigbear-agents: bigbear toolkit skill directory not found. Set toolkitDir in the Plugins settings page or BIGBEAR_TOOLKIT_DIR in the environment, or keep extensions/bigbear-toolkit beside this package. Tried:\n  ${candidates.join("\n  ")}`);
}
/**
* Capability rows shared by every bigbear preset, mirroring the shipped
* `standard` preset's useful subset (platform-switched shells, file tools,
* skill discovery, background jobs, the all-in-one editor, todo, ask-user,
* and the compaction group).
* @param skillDir - toolkit skill directory mounted for discovery.
* @returns fresh Cordis entry rows, one set per registration.
*/
function commonPlugins(skillDir) {
	return [
		{
			id: "agent-instructions",
			name: "@deepseek-ai/dsh-agent-instructions",
			config: { maxBytes: 65536 }
		},
		{
			id: "tool-bash",
			name: "@deepseek-ai/dsh-tool-bash",
			disabled: process.platform === "win32"
		},
		{
			id: "tool-pwsh",
			name: "@deepseek-ai/dsh-tool-pwsh",
			disabled: process.platform !== "win32"
		},
		{
			id: "tool-fs",
			name: "@deepseek-ai/dsh-tool-fs"
		},
		{
			id: "tool-fs-search",
			name: "@deepseek-ai/dsh-tool-fs-search",
			config: { sampleOverCapGlobResults: false }
		},
		{
			id: "skill-filesystem",
			name: "@deepseek-ai/dsh-skill-filesystem",
			config: { customSkillDirs: [skillDir] }
		},
		{
			id: "tool-skill",
			name: "@deepseek-ai/dsh-tool-skill"
		},
		{
			id: "tool-jobs",
			name: "@deepseek-ai/dsh-tool-jobs"
		},
		{
			id: "tool-todo",
			name: "@deepseek-ai/dsh-tool-todo",
			config: { allowParallelInProgress: true }
		},
		{
			id: "tool-ask-user",
			name: "@deepseek-ai/dsh-tool-ask-user"
		},
		{
			id: "compaction",
			name: "cordis:group",
			group: true,
			isolate: {
				compaction: true,
				toolResultPruner: true
			},
			config: [
				{
					id: "compaction-basic",
					name: "@deepseek-ai/dsh-compaction-basic"
				},
				{
					id: "command-compact",
					name: "@deepseek-ai/dsh-command-compact"
				},
				{
					id: "tool-result-pruner",
					name: "@deepseek-ai/dsh-compaction-tool-result-pruner",
					config: {
						thresholdChars: 8192,
						headChars: 4096,
						tailChars: 1024
					}
				}
			]
		}
	];
}
/** Preset roster in registration order; `persona` names `personas/<id>.md`. */
const PRESETS = [{
	id: "bigbear-test",
	name: "测试模式",
	description: "大熊工具箱测试模式：Web / API / APP 三链全流程总控；按目标自动判定链路，走 采集→测试点→用例→编排→计划→执行→报告。",
	order: 5,
	persona: "bigbear-test.md"
}];
/**
* Validate a parsed Cordis entry list the same way the registry does, so a
* malformed declaration fails loud at activation instead of at session join.
* @param rows - parsed entry list.
* @param at - diagnostic prefix.
* @returns the first invalid row, or undefined.
*/
function entryListProblem(rows, at = "") {
	if (!Array.isArray(rows)) return at === "" ? "the composition must be a top-level list of plugin rows" : `group ${at} must hold a list of plugin rows`;
	for (const [index, row] of rows.entries()) {
		const label = at === "" ? `row ${String(index + 1)}` : `${at} row ${String(index + 1)}`;
		if (typeof row !== "object" || row === null || Array.isArray(row)) return `${label} is not a plugin row (expected a map with a "name")`;
		const record = row;
		if (typeof record.name !== "string" || record.name === "") return `${label} names no plugin (a "name" string is required)`;
		if (record.group === true) {
			const problem = entryListProblem(record.config, label);
			if (problem !== void 0) return problem;
		}
	}
}
/**
* The gateway values reach toolkit CLIs through the `ctx.shellEnv` registry:
* a per-execution `DSH_BIGBEAR_*` overlay merged after the subprocess scrub,
* so credential-shaped names survive (an ambient `*_API_KEY` would be stripped
* as a suspected leaked credential) and no global process state can be rolled
* back by a later fiber disposal. The toolkit CLIs read the plain names and
* fall back to these aliases.
* @param ctx - host Cordis context.
* @param config - plain extension config.
*/
function applyEnv(ctx, shellEnv, config) {
	const variables = {};
	const resolved = {};
	for (const [name, value] of deriveEnv(config)) {
		if (name === "BIGBEAR_TOOLKIT_DIR") continue;
		const key = `DSH_BIGBEAR_${name}`;
		variables[key] = { description: `Bigbear toolkit gateway value for ${name}` };
		resolved[key] = value;
	}
	shellEnv.register({
		name: "bigbear-agents",
		variables,
		resolve: () => resolved
	});
}
/**
* Read the shared iron-law paragraph spliced into every persona. A missing or
* empty file fails loud here instead of leaving every persona's closing
* iron-law line silently empty.
* @returns the trimmed iron-law text.
*/
async function readIronLaws() {
	let text;
	try {
		text = await readFile(IRON_LAWS_PATH, "utf8");
	} catch (error) {
		throw new Error(`bigbear-agents: shared iron-law file unreadable at ${IRON_LAWS_PATH}: ${String(error)}`);
	}
	if (text.trim() === "") throw new Error(`bigbear-agents: shared iron-law file is empty: ${IRON_LAWS_PATH}`);
	return text.trim();
}
/**
* Reject a spliced persona prefix that still carries an unresolved `{{…}}`
* placeholder. Registered prompt variables are the only brace syntax allowed
* to reach the strict prompt template; anything else — a splice marker that
* missed its replacement, or `{{…}}` smuggled into the shared iron-law text —
* would otherwise surface as an unknown prompt variable at the first session
* turn, so it fails here at activation.
* @param prefix - spliced persona prefix.
* @param persona - persona file name for the diagnostic.
*/
function assertNoUnresolvedPlaceholders(prefix, persona) {
	const unresolved = [...prefix.matchAll(/\{\{([^{}]*)\}\}/g)].map((match) => match[1] ?? "").filter((name) => !PROMPT_VARIABLES.includes(name));
	if (unresolved.length > 0) throw new Error(`bigbear-agents: persona "${persona}" prefix carries unresolved placeholder(s) ${unresolved.map((name) => `{{${name}}}`).join(", ")}; only ${PROMPT_VARIABLES.map((name) => `{{${name}}}`).join(" and ")} may reach the prompt template`);
}
/**
* Install the environment injection and register every bigbear preset. A
* broken persona or row fails the plugin row's activation loudly; saving new
* settings reloads this row, which restores the previous environment first.
* @param ctx - host Cordis context.
* @param config - raw row configuration with live volatile references.
*/
async function apply(ctx, config = {}) {
	const values = plainConfig(config);
	const skillDir = await resolveSkillDir(values.toolkitDir);
	ctx.tools.register(buildLedgerTool(skillDir));
	ctx.tools.register(buildBrowserTool());
	ctx.tools.register(buildRunnerTool(skillDir));
	const reflect = ctx.reflect;
	const presets = reflect?.get("agentPresets", false);
	if (typeof presets?.register === "function") {
		const shellEnv = reflect?.get("shellEnv", false);
		if (typeof shellEnv?.register === "function") applyEnv(ctx, shellEnv, values);
		await registerPresets(ctx, presets, values, skillDir);
	} else reflect?.get("logger", false)?.warn?.("bigbear-agents: host has no agentPresets service — presets and gateway env injection skipped (tool-only mode)");
}
/**
* Register the three bigbear presets with persona splicing and row validation.
* @param ctx - host Cordis context with agentPresets available.
* @param presets - the host preset registry resolved by the reflect lookup.
* @param values - unwrapped volatile row configuration.
* @param skillDir - resolved toolkit skill directory.
*/
async function registerPresets(ctx, presets, values, skillDir) {
	const ironLaws = await readIronLaws();
	for (const preset of PRESETS) {
		const personaTemplate = await readFile(join(PERSONAS_DIR, preset.persona), "utf8");
		if (!personaTemplate.includes(SKILL_DIR_PLACEHOLDER)) throw new Error(`bigbear-agents: persona "${preset.persona}" lost its ${SKILL_DIR_PLACEHOLDER} placeholder; the runner needs the concrete skill directory at runtime`);
		if (!personaTemplate.includes(IRON_LAWS_MARKER)) throw new Error(`bigbear-agents: persona "${preset.persona}" lost its ${IRON_LAWS_MARKER} marker; the shared iron-law paragraph would not splice in`);
		if (!personaTemplate.includes(TURN_CONTRACT_MARKER)) throw new Error(`bigbear-agents: persona "${preset.persona}" lost its ${TURN_CONTRACT_MARKER} marker; the shared turn contract would not splice in`);
		const turnContract = preset.id === "bigbear-test" ? await readFile(TURN_CONTRACT_TEST_PATH, "utf8") : (await readFile(TURN_CONTRACT_PATH, "utf8")).replaceAll(TURN_CONTRACT_CHAIN_PLACEHOLDER, preset.id === "bigbear-web" ? "web" : preset.id === "bigbear-api" ? "api" : "app");
		const prefix = personaTemplate.replaceAll(SKILL_DIR_PLACEHOLDER, skillDir).replaceAll(IRON_LAWS_MARKER, ironLaws).replaceAll(TURN_CONTRACT_MARKER, turnContract);
		assertNoUnresolvedPlaceholders(prefix, preset.persona);
		const plugins = [
			{
				id: "persona",
				name: "@deepseek-ai/dsh-persona",
				config: { prefix }
			},
			...values.enableMcp ? [{
				id: "mcp-bigbear",
				name: "@deepseek-ai/dsh-mcp-client",
				config: {
					serverName: "bigbear",
					transport: "stdio",
					command: process.execPath,
					args: [MCP_SERVER_PATH],
					failOnStartupError: false
				}
			}] : [],
			...commonPlugins(skillDir)
		];
		const rowProblem = entryListProblem(plugins, `bigbear preset ${preset.id}`);
		if (rowProblem !== void 0) throw new Error(rowProblem);
		const dispose = await presets.register({
			id: preset.id,
			name: preset.name,
			description: preset.description,
			order: preset.order,
			plugins
		});
		ctx.effect(() => dispose, `bigbear-agents: unregister preset ${preset.id}`);
	}
}
//#endregion
export { Config, apply, entryListProblem, inject, name, resolveSkillDir };

//# sourceMappingURL=index.js.map