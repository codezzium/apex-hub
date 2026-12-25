export const MODULE_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const LOCAL_NAME_PATTERN = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/;
export const OP_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-zA-Z0-9]*)+$/;
export const TOPIC_PATTERN =
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-zA-Z0-9]*)*(?::[A-Za-z0-9_.-]{1,128})?$/;

export function isModuleId(value: string): boolean {
  return MODULE_ID_PATTERN.test(value);
}

export function isLocalName(value: string): boolean {
  return LOCAL_NAME_PATTERN.test(value);
}

export function qualify(moduleId: string, localName: string): string {
  if (!isModuleId(moduleId)) {
    throw new Error(`invalid module id "${moduleId}"`);
  }
  if (!isLocalName(localName)) {
    throw new Error(`invalid name "${localName}" in module "${moduleId}"`);
  }
  return `${moduleId}.${localName}`;
}

export interface TopicParts {
  readonly family: string;
  readonly key: string | null;
}

export function splitTopic(topic: string): TopicParts | null {
  if (!TOPIC_PATTERN.test(topic)) {
    return null;
  }
  const colon = topic.indexOf(":");
  return colon === -1
    ? { family: topic, key: null }
    : { family: topic.slice(0, colon), key: topic.slice(colon + 1) };
}
