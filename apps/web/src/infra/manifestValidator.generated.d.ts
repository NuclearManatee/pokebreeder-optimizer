// C13d: import contract for the Ajv-standalone-generated manifest validator
// (manifestValidator.generated.js). The generated module is plain ESM and is
// not part of the tsc program (tsconfig includes *.ts only), so this
// declaration supplies the shape used by manifest.ts, including the Ajv
// error-array contract the MANIFEST_INVALID message is built from.
interface ManifestValidatorFn {
  (data: unknown): boolean;
  errors: Array<{ instancePath: string; message?: string }> | null;
}

declare const manifestValidator: ManifestValidatorFn;

export default manifestValidator;
