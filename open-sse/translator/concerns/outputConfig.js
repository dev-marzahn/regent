export function removeEffort(body) {
  const { effort: _effort, ...otherFields } = body.output_config ?? {};
  if (Object.keys(otherFields).length) body.output_config = otherFields;
  else delete body.output_config;
}
