/**
 * Zero-dependency OTLP Protobuf wire codec targeting ExportLogsServiceRequest
 * and ExportTraceServiceRequest. Preserves all unknown fields verbatim so
 * pass-through spans, logs, and resource metadata never lose fidelity.
 */

export const WIRE_VARINT = 0;
export const WIRE_64BIT = 1;
export const WIRE_LEN = 2;
export const WIRE_32BIT = 5;

export interface RawField {
  fieldNumber: number;
  wireType: number;
  raw: Buffer;
}

export interface ProtoAnyValue {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string;
  doubleValue?: number;
  arrayValue?: { values: ProtoAnyValue[] };
  kvlistValue?: { values: ProtoKeyValue[] };
  bytesValue?: Buffer;
  unknown?: RawField[];
}

export interface ProtoKeyValue {
  key: string;
  value?: ProtoAnyValue;
  unknown?: RawField[];
}

export interface ProtoResource {
  attributes: ProtoKeyValue[];
  unknown: RawField[];
}

export interface ProtoLogRecord {
  body?: ProtoAnyValue;
  attributes: ProtoKeyValue[];
  eventName?: string;
  unknown: RawField[];
}

export interface ProtoScopeLogs {
  scope?: ProtoScope;
  logRecords: ProtoLogRecord[];
  unknown: RawField[];
}

export interface ProtoResourceLogs {
  resource?: ProtoResource;
  scopeLogs: ProtoScopeLogs[];
  unknown: RawField[];
}

export interface ProtoExportLogsRequest {
  resourceLogs: ProtoResourceLogs[];
  unknown: RawField[];
}

export interface ProtoStatus {
  message?: string;
  unknown: RawField[];
}

export interface ProtoSpanEvent {
  name?: string;
  attributes: ProtoKeyValue[];
  unknown: RawField[];
}

export interface ProtoSpanLink {
  attributes: ProtoKeyValue[];
  unknown: RawField[];
}

export interface ProtoSpan {
  name?: string;
  attributes: ProtoKeyValue[];
  events?: ProtoSpanEvent[];
  links?: ProtoSpanLink[];
  status?: ProtoStatus;
  unknown: RawField[];
}

export interface ProtoScopeSpans {
  scope?: ProtoScope;
  spans: ProtoSpan[];
  unknown: RawField[];
}

export interface ProtoResourceSpans {
  resource?: ProtoResource;
  scopeSpans: ProtoScopeSpans[];
  unknown: RawField[];
}

export interface ProtoExportTracesRequest {
  resourceSpans: ProtoResourceSpans[];
  unknown: RawField[];
}

export interface ProtoScope {
  attributes: ProtoKeyValue[];
  unknown: RawField[];
}

export interface ProtoExemplar {
  filteredAttributes: ProtoKeyValue[];
  unknown: RawField[];
}

export interface ProtoMetricDataPoint {
  attrField: number;
  exemplarField: number;
  attributes: ProtoKeyValue[];
  exemplars: ProtoExemplar[];
  unknown: RawField[];
}

export interface ProtoMetricData {
  fieldNumber: number;
  dataPoints: ProtoMetricDataPoint[];
  unknown: RawField[];
}

export interface ProtoMetric {
  name?: string;
  description?: string;
  data?: ProtoMetricData;
  metadata: ProtoKeyValue[];
  unknown: RawField[];
}

export interface ProtoScopeMetrics {
  scope?: ProtoScope;
  metrics: ProtoMetric[];
  unknown: RawField[];
}

export interface ProtoResourceMetrics {
  resource?: ProtoResource;
  scopeMetrics: ProtoScopeMetrics[];
  unknown: RawField[];
}

export interface ProtoExportMetricsRequest {
  resourceMetrics: ProtoResourceMetrics[];
  unknown: RawField[];
}

class WireReader {
  private readonly buf: Buffer;
  pos = 0;

  constructor(buf: Buffer) {
    this.buf = buf;
  }

  eof(): boolean {
    return this.pos >= this.buf.length;
  }

  readVarint(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.buf.length) {
      const byte = this.buf[this.pos]!;
      this.pos += 1;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 70n) throw new Error("protobuf varint overflow");
    }
    throw new Error("truncated protobuf varint");
  }

  readTag(): { fieldNumber: number; wireType: number } {
    const tag = this.readVarint();
    const wireType = Number(tag & 7n);
    const fieldNumber = Number(tag >> 3n);
    if (fieldNumber <= 0) throw new Error("invalid protobuf field number");
    return { fieldNumber, wireType };
  }

  readBytes(length: number): Buffer {
    if (length < 0 || this.pos + length > this.buf.length) {
      throw new Error("truncated protobuf length-delimited field");
    }
    const slice = this.buf.subarray(this.pos, this.pos + length);
    this.pos += length;
    return slice;
  }

  readLengthDelimited(): Buffer {
    const len = Number(this.readVarint());
    if (!Number.isSafeInteger(len) || len < 0) {
      throw new Error("invalid protobuf length");
    }
    return this.readBytes(len);
  }

  readRawValue(wireType: number): Buffer {
    if (wireType === WIRE_VARINT) {
      const start = this.pos;
      this.readVarint();
      return this.buf.subarray(start, this.pos);
    }
    if (wireType === WIRE_64BIT) return this.readBytes(8);
    if (wireType === WIRE_32BIT) return this.readBytes(4);
    if (wireType === WIRE_LEN) {
      const start = this.pos;
      const len = Number(this.readVarint());
      this.readBytes(len);
      return this.buf.subarray(start, this.pos);
    }
    throw new Error(`unsupported protobuf wire type: ${wireType}`);
  }
}

function encodeVarint(value: bigint): Buffer {
  let v = value < 0n ? BigInt.asUintN(64, value) : value;
  const bytes: number[] = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeTag(fieldNumber: number, wireType: number): Buffer {
  return encodeVarint((BigInt(fieldNumber) << 3n) | BigInt(wireType));
}

function encodeLenField(fieldNumber: number, payload: Buffer): Buffer {
  return Buffer.concat([
    encodeTag(fieldNumber, WIRE_LEN),
    encodeVarint(BigInt(payload.length)),
    payload,
  ]);
}

function encodeStringField(fieldNumber: number, text: string): Buffer {
  return encodeLenField(fieldNumber, Buffer.from(text, "utf8"));
}

function encodeRawFields(unknown?: RawField[]): Buffer[] {
  if (!unknown || unknown.length === 0) return [];
  return unknown.map((f) =>
    Buffer.concat([encodeTag(f.fieldNumber, f.wireType), f.raw]),
  );
}

function readAnyValueField(
  r: WireReader,
  fieldNumber: number,
  wireType: number,
  out: ProtoAnyValue,
): boolean {
  if (fieldNumber === 1 && wireType === WIRE_LEN) {
    out.stringValue = r.readLengthDelimited().toString("utf8");
    return true;
  }
  if (fieldNumber === 2 && wireType === WIRE_VARINT) {
    out.boolValue = r.readVarint() !== 0n;
    return true;
  }
  if (fieldNumber === 3 && wireType === WIRE_VARINT) {
    out.intValue = BigInt.asIntN(64, r.readVarint()).toString();
    return true;
  }
  if (fieldNumber === 4 && wireType === WIRE_64BIT) {
    out.doubleValue = r.readBytes(8).readDoubleLE(0);
    return true;
  }
  return readAnyCompositeField(r, fieldNumber, wireType, out);
}

function readAnyCompositeField(
  r: WireReader,
  fieldNumber: number,
  wireType: number,
  out: ProtoAnyValue,
): boolean {
  if (wireType !== WIRE_LEN) return false;
  if (fieldNumber === 5) {
    out.arrayValue = decodeArrayValue(r.readLengthDelimited());
    return true;
  }
  if (fieldNumber === 6) {
    out.kvlistValue = decodeKvList(r.readLengthDelimited());
    return true;
  }
  if (fieldNumber === 7) {
    out.bytesValue = Buffer.from(r.readLengthDelimited());
    return true;
  }
  return false;
}

function decodeAnyValue(buf: Buffer): ProtoAnyValue {
  const r = new WireReader(buf);
  const out: ProtoAnyValue = {};
  const unknown: RawField[] = [];
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (!readAnyValueField(r, fieldNumber, wireType, out)) {
      unknown.push({ fieldNumber, wireType, raw: r.readRawValue(wireType) });
    }
  }
  if (unknown.length > 0) out.unknown = unknown;
  return out;
}

function decodeArrayValue(buf: Buffer): { values: ProtoAnyValue[] } {
  const r = new WireReader(buf);
  const values: ProtoAnyValue[] = [];
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      values.push(decodeAnyValue(r.readLengthDelimited()));
    } else {
      r.readRawValue(wireType);
    }
  }
  return { values };
}

function decodeKvList(buf: Buffer): { values: ProtoKeyValue[] } {
  const r = new WireReader(buf);
  const values: ProtoKeyValue[] = [];
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      values.push(decodeKeyValue(r.readLengthDelimited()));
    } else {
      r.readRawValue(wireType);
    }
  }
  return { values };
}

function decodeKeyValue(buf: Buffer): ProtoKeyValue {
  const r = new WireReader(buf);
  const kv: ProtoKeyValue = { key: "" };
  const unknown: RawField[] = [];
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      kv.key = r.readLengthDelimited().toString("utf8");
    } else if (fieldNumber === 2 && wireType === WIRE_LEN) {
      kv.value = decodeAnyValue(r.readLengthDelimited());
    } else {
      unknown.push({ fieldNumber, wireType, raw: r.readRawValue(wireType) });
    }
  }
  if (unknown.length > 0) kv.unknown = unknown;
  return kv;
}

function decodeResource(buf: Buffer): ProtoResource {
  const r = new WireReader(buf);
  const res: ProtoResource = { attributes: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      res.attributes.push(decodeKeyValue(r.readLengthDelimited()));
    } else {
      res.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return res;
}

function decodeLogRecord(buf: Buffer): ProtoLogRecord {
  const r = new WireReader(buf);
  const rec: ProtoLogRecord = { attributes: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 5 && wireType === WIRE_LEN) {
      rec.body = decodeAnyValue(r.readLengthDelimited());
    } else if (fieldNumber === 6 && wireType === WIRE_LEN) {
      rec.attributes.push(decodeKeyValue(r.readLengthDelimited()));
    } else if (fieldNumber === 12 && wireType === WIRE_LEN) {
      rec.eventName = r.readLengthDelimited().toString("utf8");
    } else {
      rec.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return rec;
}

function decodeScopeLogs(buf: Buffer): ProtoScopeLogs {
  const r = new WireReader(buf);
  const sl: ProtoScopeLogs = { logRecords: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      sl.scope = decodeScope(r.readLengthDelimited());
    } else if (fieldNumber === 2 && wireType === WIRE_LEN) {
      sl.logRecords.push(decodeLogRecord(r.readLengthDelimited()));
    } else {
      sl.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return sl;
}

function decodeResourceLogs(buf: Buffer): ProtoResourceLogs {
  const r = new WireReader(buf);
  const rl: ProtoResourceLogs = { scopeLogs: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      rl.resource = decodeResource(r.readLengthDelimited());
    } else if (fieldNumber === 2 && wireType === WIRE_LEN) {
      rl.scopeLogs.push(decodeScopeLogs(r.readLengthDelimited()));
    } else {
      rl.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return rl;
}

export function decodeExportLogsRequest(buf: Buffer): ProtoExportLogsRequest {
  const r = new WireReader(buf);
  const req: ProtoExportLogsRequest = { resourceLogs: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      req.resourceLogs.push(decodeResourceLogs(r.readLengthDelimited()));
    } else {
      req.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return req;
}

function decodeStatus(buf: Buffer): ProtoStatus {
  const r = new WireReader(buf);
  const status: ProtoStatus = { unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 2 && wireType === WIRE_LEN) {
      status.message = r.readLengthDelimited().toString("utf8");
    } else {
      status.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return status;
}

function decodeSpanEvent(buf: Buffer): ProtoSpanEvent {
  const r = new WireReader(buf);
  const ev: ProtoSpanEvent = { attributes: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 2 && wireType === WIRE_LEN) {
      ev.name = r.readLengthDelimited().toString("utf8");
    } else if (fieldNumber === 3 && wireType === WIRE_LEN) {
      ev.attributes.push(decodeKeyValue(r.readLengthDelimited()));
    } else {
      ev.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return ev;
}

function decodeSpanLink(buf: Buffer): ProtoSpanLink {
  const r = new WireReader(buf);
  const link: ProtoSpanLink = { attributes: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 4 && wireType === WIRE_LEN) {
      link.attributes.push(decodeKeyValue(r.readLengthDelimited()));
    } else {
      link.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return link;
}

function readSpanField(
  r: WireReader,
  fieldNumber: number,
  wireType: number,
  span: ProtoSpan,
): boolean {
  if (wireType !== WIRE_LEN) return false;
  if (fieldNumber === 5) {
    span.name = r.readLengthDelimited().toString("utf8");
    return true;
  }
  if (fieldNumber === 9) {
    span.attributes.push(decodeKeyValue(r.readLengthDelimited()));
    return true;
  }
  if (fieldNumber === 11) {
    span.events!.push(decodeSpanEvent(r.readLengthDelimited()));
    return true;
  }
  if (fieldNumber === 13) {
    span.links!.push(decodeSpanLink(r.readLengthDelimited()));
    return true;
  }
  if (fieldNumber === 15) {
    span.status = decodeStatus(r.readLengthDelimited());
    return true;
  }
  return false;
}

function decodeSpan(buf: Buffer): ProtoSpan {
  const r = new WireReader(buf);
  const span: ProtoSpan = {
    attributes: [],
    events: [],
    links: [],
    unknown: [],
  };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (!readSpanField(r, fieldNumber, wireType, span)) {
      span.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return span;
}

function decodeScopeSpans(buf: Buffer): ProtoScopeSpans {
  const r = new WireReader(buf);
  const ss: ProtoScopeSpans = { spans: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      ss.scope = decodeScope(r.readLengthDelimited());
    } else if (fieldNumber === 2 && wireType === WIRE_LEN) {
      ss.spans.push(decodeSpan(r.readLengthDelimited()));
    } else {
      ss.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return ss;
}

function decodeResourceSpans(buf: Buffer): ProtoResourceSpans {
  const r = new WireReader(buf);
  const rs: ProtoResourceSpans = { scopeSpans: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      rs.resource = decodeResource(r.readLengthDelimited());
    } else if (fieldNumber === 2 && wireType === WIRE_LEN) {
      rs.scopeSpans.push(decodeScopeSpans(r.readLengthDelimited()));
    } else {
      rs.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return rs;
}

export function decodeExportTracesRequest(
  buf: Buffer,
): ProtoExportTracesRequest {
  const r = new WireReader(buf);
  const req: ProtoExportTracesRequest = { resourceSpans: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      req.resourceSpans.push(decodeResourceSpans(r.readLengthDelimited()));
    } else {
      req.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return req;
}

function encodeAnyValue(val: ProtoAnyValue): Buffer {
  const parts: Buffer[] = [];
  if (val.stringValue !== undefined) {
    parts.push(encodeStringField(1, val.stringValue));
  } else if (val.boolValue !== undefined) {
    parts.push(
      encodeTag(2, WIRE_VARINT),
      encodeVarint(val.boolValue ? 1n : 0n),
    );
  } else if (val.intValue !== undefined) {
    parts.push(encodeTag(3, WIRE_VARINT), encodeVarint(BigInt(val.intValue)));
  } else if (val.doubleValue !== undefined) {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(val.doubleValue, 0);
    parts.push(encodeTag(4, WIRE_64BIT), b);
  } else if (val.arrayValue !== undefined) {
    const inner = Buffer.concat(
      val.arrayValue.values.map((v) => encodeLenField(1, encodeAnyValue(v))),
    );
    parts.push(encodeLenField(5, inner));
  } else if (val.kvlistValue !== undefined) {
    const inner = Buffer.concat(
      val.kvlistValue.values.map((kv) => encodeLenField(1, encodeKeyValue(kv))),
    );
    parts.push(encodeLenField(6, inner));
  } else if (val.bytesValue !== undefined) {
    parts.push(encodeLenField(7, val.bytesValue));
  }
  parts.push(...encodeRawFields(val.unknown));
  return Buffer.concat(parts);
}

function encodeKeyValue(kv: ProtoKeyValue): Buffer {
  const parts: Buffer[] = [encodeStringField(1, kv.key)];
  if (kv.value !== undefined) {
    parts.push(encodeLenField(2, encodeAnyValue(kv.value)));
  }
  parts.push(...encodeRawFields(kv.unknown));
  return Buffer.concat(parts);
}

function encodeResource(res: ProtoResource): Buffer {
  const parts: Buffer[] = res.attributes.map((kv) =>
    encodeLenField(1, encodeKeyValue(kv)),
  );
  parts.push(...encodeRawFields(res.unknown));
  return Buffer.concat(parts);
}

function encodeLogRecord(rec: ProtoLogRecord): Buffer {
  const parts: Buffer[] = [...encodeRawFields(rec.unknown)];
  if (rec.body !== undefined) {
    parts.push(encodeLenField(5, encodeAnyValue(rec.body)));
  }
  for (const kv of rec.attributes) {
    parts.push(encodeLenField(6, encodeKeyValue(kv)));
  }
  if (rec.eventName !== undefined) {
    parts.push(encodeStringField(12, rec.eventName));
  }
  return Buffer.concat(parts);
}

export function encodeExportLogsRequest(req: ProtoExportLogsRequest): Buffer {
  const parts: Buffer[] = [];
  for (const rl of req.resourceLogs) {
    const rlParts: Buffer[] = [];
    if (rl.resource) {
      rlParts.push(encodeLenField(1, encodeResource(rl.resource)));
    }
    for (const sl of rl.scopeLogs) {
      const slParts: Buffer[] = [...encodeRawFields(sl.unknown)];
      if (sl.scope) slParts.push(encodeLenField(1, encodeScope(sl.scope)));
      for (const lr of sl.logRecords) {
        slParts.push(encodeLenField(2, encodeLogRecord(lr)));
      }
      rlParts.push(encodeLenField(2, Buffer.concat(slParts)));
    }
    rlParts.push(...encodeRawFields(rl.unknown));
    parts.push(encodeLenField(1, Buffer.concat(rlParts)));
  }
  parts.push(...encodeRawFields(req.unknown));
  return Buffer.concat(parts);
}

function encodeStatus(status: ProtoStatus): Buffer {
  const parts: Buffer[] = [...encodeRawFields(status.unknown)];
  if (status.message !== undefined) {
    parts.push(encodeStringField(2, status.message));
  }
  return Buffer.concat(parts);
}

function encodeSpanEvent(ev: ProtoSpanEvent): Buffer {
  const parts: Buffer[] = [...encodeRawFields(ev.unknown)];
  if (ev.name !== undefined) {
    parts.push(encodeStringField(2, ev.name));
  }
  for (const kv of ev.attributes) {
    parts.push(encodeLenField(3, encodeKeyValue(kv)));
  }
  return Buffer.concat(parts);
}

function encodeSpanLink(link: ProtoSpanLink): Buffer {
  const parts: Buffer[] = [...encodeRawFields(link.unknown)];
  for (const kv of link.attributes) {
    parts.push(encodeLenField(4, encodeKeyValue(kv)));
  }
  return Buffer.concat(parts);
}

function encodeSpan(span: ProtoSpan): Buffer {
  const parts: Buffer[] = [...encodeRawFields(span.unknown)];
  if (span.name !== undefined) {
    parts.push(encodeStringField(5, span.name));
  }
  for (const kv of span.attributes) {
    parts.push(encodeLenField(9, encodeKeyValue(kv)));
  }
  for (const ev of span.events ?? []) {
    parts.push(encodeLenField(11, encodeSpanEvent(ev)));
  }
  for (const link of span.links ?? []) {
    parts.push(encodeLenField(13, encodeSpanLink(link)));
  }
  if (span.status) {
    parts.push(encodeLenField(15, encodeStatus(span.status)));
  }
  return Buffer.concat(parts);
}

export function encodeExportTracesRequest(
  req: ProtoExportTracesRequest,
): Buffer {
  const parts: Buffer[] = [];
  for (const rs of req.resourceSpans) {
    const rsParts: Buffer[] = [];
    if (rs.resource) {
      rsParts.push(encodeLenField(1, encodeResource(rs.resource)));
    }
    for (const ss of rs.scopeSpans) {
      const ssParts: Buffer[] = [...encodeRawFields(ss.unknown)];
      if (ss.scope) ssParts.push(encodeLenField(1, encodeScope(ss.scope)));
      for (const sp of ss.spans) {
        ssParts.push(encodeLenField(2, encodeSpan(sp)));
      }
      rsParts.push(encodeLenField(2, Buffer.concat(ssParts)));
    }
    rsParts.push(...encodeRawFields(rs.unknown));
    parts.push(encodeLenField(1, Buffer.concat(rsParts)));
  }
  parts.push(...encodeRawFields(req.unknown));
  return Buffer.concat(parts);
}

const METRIC_DATA_SPECS: Readonly<
  Record<number, { attrField: number; exemplarField: number }>
> = {
  5: { attrField: 7, exemplarField: 5 }, // Gauge -> NumberDataPoint
  7: { attrField: 7, exemplarField: 5 }, // Sum -> NumberDataPoint
  9: { attrField: 9, exemplarField: 8 }, // Histogram -> HistogramDataPoint
  10: { attrField: 1, exemplarField: 11 }, // ExponentialHistogram -> ExponentialHistogramDataPoint
  11: { attrField: 7, exemplarField: 0 }, // Summary -> SummaryDataPoint
};

function decodeScope(buf: Buffer): ProtoScope {
  const r = new WireReader(buf);
  const scope: ProtoScope = { attributes: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 3 && wireType === WIRE_LEN) {
      scope.attributes.push(decodeKeyValue(r.readLengthDelimited()));
    } else {
      scope.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return scope;
}

function encodeScope(scope: ProtoScope): Buffer {
  return Buffer.concat([
    ...encodeRawFields(scope.unknown),
    ...scope.attributes.map((kv) => encodeLenField(3, encodeKeyValue(kv))),
  ]);
}

function decodeExemplar(buf: Buffer): ProtoExemplar {
  const r = new WireReader(buf);
  const ex: ProtoExemplar = { filteredAttributes: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 7 && wireType === WIRE_LEN) {
      ex.filteredAttributes.push(decodeKeyValue(r.readLengthDelimited()));
    } else {
      ex.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return ex;
}

function encodeExemplar(ex: ProtoExemplar): Buffer {
  return Buffer.concat([
    ...encodeRawFields(ex.unknown),
    ...ex.filteredAttributes.map((kv) => encodeLenField(7, encodeKeyValue(kv))),
  ]);
}

function decodeMetricDataPoint(
  buf: Buffer,
  attrField: number,
  exemplarField: number,
): ProtoMetricDataPoint {
  const r = new WireReader(buf);
  const dp: ProtoMetricDataPoint = {
    attrField,
    exemplarField,
    attributes: [],
    exemplars: [],
    unknown: [],
  };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === attrField && wireType === WIRE_LEN) {
      dp.attributes.push(decodeKeyValue(r.readLengthDelimited()));
    } else if (
      exemplarField > 0 &&
      fieldNumber === exemplarField &&
      wireType === WIRE_LEN
    ) {
      dp.exemplars.push(decodeExemplar(r.readLengthDelimited()));
    } else {
      dp.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return dp;
}

function encodeMetricDataPoint(dp: ProtoMetricDataPoint): Buffer {
  const parts: Buffer[] = [
    ...encodeRawFields(dp.unknown),
    ...dp.attributes.map((kv) =>
      encodeLenField(dp.attrField, encodeKeyValue(kv)),
    ),
  ];
  if (dp.exemplarField > 0) {
    for (const ex of dp.exemplars) {
      parts.push(encodeLenField(dp.exemplarField, encodeExemplar(ex)));
    }
  }
  return Buffer.concat(parts);
}

function decodeMetricData(fieldNumber: number, buf: Buffer): ProtoMetricData {
  const spec = METRIC_DATA_SPECS[fieldNumber]!;
  const r = new WireReader(buf);
  const data: ProtoMetricData = { fieldNumber, dataPoints: [], unknown: [] };
  while (!r.eof()) {
    const tag = r.readTag();
    if (tag.fieldNumber === 1 && tag.wireType === WIRE_LEN) {
      data.dataPoints.push(
        decodeMetricDataPoint(
          r.readLengthDelimited(),
          spec.attrField,
          spec.exemplarField,
        ),
      );
    } else {
      data.unknown.push({
        fieldNumber: tag.fieldNumber,
        wireType: tag.wireType,
        raw: r.readRawValue(tag.wireType),
      });
    }
  }
  return data;
}

function encodeMetricData(data: ProtoMetricData): Buffer {
  return Buffer.concat([
    ...encodeRawFields(data.unknown),
    ...data.dataPoints.map((dp) =>
      encodeLenField(1, encodeMetricDataPoint(dp)),
    ),
  ]);
}

function decodeMetric(buf: Buffer): ProtoMetric {
  const r = new WireReader(buf);
  const metric: ProtoMetric = { metadata: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      metric.name = r.readLengthDelimited().toString("utf8");
    } else if (fieldNumber === 2 && wireType === WIRE_LEN) {
      metric.description = r.readLengthDelimited().toString("utf8");
    } else if (fieldNumber === 12 && wireType === WIRE_LEN) {
      metric.metadata.push(decodeKeyValue(r.readLengthDelimited()));
    } else if (fieldNumber in METRIC_DATA_SPECS && wireType === WIRE_LEN) {
      metric.data = decodeMetricData(fieldNumber, r.readLengthDelimited());
    } else {
      metric.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return metric;
}

function encodeMetric(metric: ProtoMetric): Buffer {
  const parts: Buffer[] = [...encodeRawFields(metric.unknown)];
  if (metric.name !== undefined) parts.push(encodeStringField(1, metric.name));
  if (metric.description !== undefined) {
    parts.push(encodeStringField(2, metric.description));
  }
  if (metric.data) {
    parts.push(
      encodeLenField(metric.data.fieldNumber, encodeMetricData(metric.data)),
    );
  }
  for (const kv of metric.metadata) {
    parts.push(encodeLenField(12, encodeKeyValue(kv)));
  }
  return Buffer.concat(parts);
}

function decodeScopeMetrics(buf: Buffer): ProtoScopeMetrics {
  const r = new WireReader(buf);
  const sm: ProtoScopeMetrics = { metrics: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      sm.scope = decodeScope(r.readLengthDelimited());
    } else if (fieldNumber === 2 && wireType === WIRE_LEN) {
      sm.metrics.push(decodeMetric(r.readLengthDelimited()));
    } else {
      sm.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return sm;
}

function decodeResourceMetrics(buf: Buffer): ProtoResourceMetrics {
  const r = new WireReader(buf);
  const rm: ProtoResourceMetrics = { scopeMetrics: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      rm.resource = decodeResource(r.readLengthDelimited());
    } else if (fieldNumber === 2 && wireType === WIRE_LEN) {
      rm.scopeMetrics.push(decodeScopeMetrics(r.readLengthDelimited()));
    } else {
      rm.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return rm;
}

export function decodeExportMetricsRequest(
  buf: Buffer,
): ProtoExportMetricsRequest {
  const r = new WireReader(buf);
  const req: ProtoExportMetricsRequest = { resourceMetrics: [], unknown: [] };
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_LEN) {
      req.resourceMetrics.push(decodeResourceMetrics(r.readLengthDelimited()));
    } else {
      req.unknown.push({
        fieldNumber,
        wireType,
        raw: r.readRawValue(wireType),
      });
    }
  }
  return req;
}

export function encodeExportMetricsRequest(
  req: ProtoExportMetricsRequest,
): Buffer {
  const parts: Buffer[] = [];
  for (const rm of req.resourceMetrics) {
    const rmParts: Buffer[] = [];
    if (rm.resource) {
      rmParts.push(encodeLenField(1, encodeResource(rm.resource)));
    }
    for (const sm of rm.scopeMetrics) {
      const smParts: Buffer[] = [...encodeRawFields(sm.unknown)];
      if (sm.scope) smParts.push(encodeLenField(1, encodeScope(sm.scope)));
      for (const m of sm.metrics) {
        smParts.push(encodeLenField(2, encodeMetric(m)));
      }
      rmParts.push(encodeLenField(2, Buffer.concat(smParts)));
    }
    rmParts.push(...encodeRawFields(rm.unknown));
    parts.push(encodeLenField(1, Buffer.concat(rmParts)));
  }
  parts.push(...encodeRawFields(req.unknown));
  return Buffer.concat(parts);
}

function hasPartialSuccessRejectedCount(buf: Buffer): boolean {
  const r = new WireReader(buf);
  while (!r.eof()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1 && wireType === WIRE_VARINT) {
      if (r.readVarint() > 0n) return true;
    } else {
      r.readRawValue(wireType);
    }
  }
  return false;
}

export function hasProtobufPartialRejections(buf: Buffer): boolean {
  if (buf.length === 0) return false;
  try {
    const r = new WireReader(buf);
    while (!r.eof()) {
      const { fieldNumber, wireType } = r.readTag();
      if (fieldNumber === 1 && wireType === WIRE_LEN) {
        if (hasPartialSuccessRejectedCount(r.readLengthDelimited())) {
          return true;
        }
      } else {
        r.readRawValue(wireType);
      }
    }
  } catch {
    return false;
  }
  return false;
}
