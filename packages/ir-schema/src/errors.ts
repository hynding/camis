export type IrErrorCode =
  | "invalid_document"
  | "invalid_identifier"
  | "empty_enumeration"
  | "invalid_min_max"
  | "invalid_pattern"
  | "invalid_decimal_digits"
  | "enum_default_not_member"
  | "duplicate_field"
  | "unknown_field_key"
  | "empty_dynamic_zone"
  | "reserved_field_name"
  | "invalid_default_type"
  | "invalid_plural_name"
  | "duplicate_plural_name"
  | "unknown_uid_target"
  | "unknown_upsert_field"
  | "non_unique_upsert_field"
  | "unknown_relation_target"
  | "invalid_on_delete"
  | "invalid_include_deleted"
  | "invalid_polymorphic_inverse"
  | "unknown_component_ref"
  | "unknown_grant_content_type"
  | "unknown_field_rule_field"
  | "unknown_assign_field"
  | "assign_not_user_relation"
  | "unknown_default_role"
  | "unknown_role_endpoint"
  | "unknown_sign_up_role"
  | "sign_up_role_not_given"
  | "sign_up_roles_without_default_role"
  | "relation_path_too_deep"
  | "unknown_relation_path"
  | "public_admin_role"
  | "duplicate_content_type_name"
  | "duplicate_component_name"
  | "cyclic_component_reference"
  | "inverse_field_collision"
  | "unknown_hook_content_type"
  | "duplicate_hook"
  | "unknown_hook_field"
  | "password_hook_not_user"
  | "hook_field_secret"
  | "cross_origin_not_public"
  | "duplicate_endpoint_middleware"
  | "endpoint_middleware_name_taken"
  | "invalid_header_name"
  | "invalid_media_type"
  | "hook_output_not_written"
  | "unknown_ai_source"
  | "ai_computed_conflict"
  | "unwritable_field"
  | "builtin_file_fields"
  | "duplicate_builtin_file"
  | "relation_to_builtin_file"
  | "email_change_without_user"
  | "sign_up_without_user"
  | "sign_up_field_reserved"
  | "duplicate_sign_up_field"
  | "duplicate_sign_up_role"
  | "sign_up_hook_name_taken"
  | "email_change_name_taken"
  | "email_change_mail_placeholder"
  | "email_change_mail_link";

export interface IrErrorLocation {
  contentType?: string;
  component?: string;
  field?: string;
  rule?: string;
  /** A project file, for what is reported about a file rather than the model. */
  file?: string;
}

export interface IrError {
  code: IrErrorCode;
  message: string;
  location: IrErrorLocation;
  path: (string | number)[];
}

export type Result<T> = { ok: true; value: T } | { ok: false; errors: IrError[] };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (errors: IrError[]): Result<never> => ({ ok: false, errors });
