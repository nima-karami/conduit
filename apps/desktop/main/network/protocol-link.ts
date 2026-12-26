import { id } from '@conduit/protocol/network/result';

export function parseProtocolLink(value: string) {
  if (
    value.length > 512 ||
    !value.startsWith('conduit://sign-in?') ||
    value.includes('#') ||
    /[\r\n\t]/.test(value)
  )
    return null;
  const params = new URL(value).searchParams;
  const request = id.safeParse(params.get('id'));
  const code = params.get('code');
  if (params.size !== 2 || !request.success || !code || code.length > 64 || code.trim() !== code)
    return null;
  return { id: request.data, code };
}
