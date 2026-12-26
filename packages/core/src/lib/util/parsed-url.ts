export function parsedUrl(url: string, setting: string): URL {
  if (!URL.canParse(url)) {
    throw new TypeError(
      `${setting} is not a valid URL. In its user name and password, percent-encode characters such as / as %2F, ? as %3F, # as %23 and @ as %40.`,
    );
  }
  return new URL(url);
}
