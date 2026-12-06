/**
 * validate.mjs — 用 ajv（devDependency）按 ppp-static.schema.json 校验文档。
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * 加载 schema 并构造校验器（draft 2020-12）。
 * @param {string} schemaPath 绝对或相对当前进程的 schema 路径
 * @returns {{validate:(d:unknown)=>boolean, errors:Array|null}}
 */
export function loadValidator(schemaPath) {
  let Ajv2020;
  let addFormats;
  try {
    Ajv2020 = require('ajv/dist/2020.js');
    addFormats = require('ajv-formats');
  } catch (err) {
    throw new Error(
      `无法加载 ajv / ajv-formats（均为 devDependency）。请先执行 npm ci / npm install。原始错误：${err.message}`,
    );
  }
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  // ajv v8 不内置 format，date-time 等需 ajv-formats 注册，否则 schema 里的
  // format 会被静默忽略（generatedAt 就校验不了）。
  addFormats(ajv);
  const validate = ajv.compile(schema);
  return {
    validate: (doc) => Boolean(validate(doc)),
    get errors() {
      return validate.errors;
    },
  };
}

/**
 * 校验并把错误格式化成多行字符串。
 * @returns {null|string} null 表示通过
 */
export function validateDoc(doc, schemaPath) {
  const v = loadValidator(schemaPath);
  if (v.validate(doc)) return null;
  return (v.errors || [])
    .map((e) => `${e.instancePath || '/'} ${e.message}`)
    .join('\n');
}

export default validateDoc;
