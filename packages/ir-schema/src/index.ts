export { fail, ok } from "./errors";
export type { IrError, IrErrorCode, IrErrorLocation, Result } from "./errors";
export {
  FIELD_TYPES,
  RELATION_KINDS,
  componentField,
  field,
  fieldApiName,
  inverseApiName,
  isTrimmed,
} from "./fields";
export type { ComponentFieldT, Field, FieldType, OnDelete, RelationKind } from "./fields";
export { patternOf } from "./pattern";
export type { Pattern } from "./pattern";
export { routablePlural } from "./plural-name";
export { component, contentType, irDocument, isPublicApiAction, servesApiAction } from "./document";
export type { Component, ContentType, IrDocument } from "./document";
export { parseDocument } from "./parse";
export type { CapabilityDescriptor, CapabilityGap, CapabilityGapReport } from "./capability";
export { apiName, collectionName, fieldName, typeName } from "./identifiers";
export {
  HOOK_SCALARS,
  HOOK_TRIGGERS,
  LIFECYCLE_TRIGGERS,
  PASSWORD_TRIGGER,
  ENDPOINT_METHODS,
  ROUTE_ACTIONS,
  WRITING_TRIGGERS,
  endpoint,
  hook,
  routeHook,
  schedule,
  shapeField,
} from "./hooks";
export type {
  Endpoint,
  EndpointMethod,
  Hook,
  HookScalar,
  HookTrigger,
  RouteAction,
  RouteHook,
  Schedule,
  ShapeField,
} from "./hooks";
export {
  DEFAULT_EMAIL_CHANGE_MINUTES,
  EMAIL_CHANGE_ENDPOINTS,
  EMAIL_CHANGE_MAIL_KINDS,
  EMAIL_CHANGE_MAILS,
  EMAIL_CHANGE_CONFIRMED,
  EMAIL_CHANGE_SENT,
  EMAIL_CHANGE_TYPE,
  emailChangeType,
} from "./accounts";
export type { Accounts, EmailChange, EmailChangeMailKind, MailText } from "./accounts";
export { ai, aiPlaceholders, AI_TRIGGERS } from "./ai";
export type { Ai, AiTrigger } from "./ai";
export { ACTION_COLORS, ACTION_GRANTS, ACTION_INPUT_TYPES, adminAction } from "./admin-actions";
export type { AdminAction } from "./admin-actions";
export { adminList, listColumn, listFilter } from "./admin-lists";
export type { AdminList, ListColumn, ListFilter } from "./admin-lists";
export { adminDetail, adminPage, adminWidget, pageAction } from "./admin-pages";
export type { AdminDetail, AdminPage, AdminWidget, PageAction } from "./admin-pages";
export { signUp, SIGN_UP_OWN_FIELDS, type SignUp } from "./sign-up";
