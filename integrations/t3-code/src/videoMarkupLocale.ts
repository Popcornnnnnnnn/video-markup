import { getLocale } from "gt-react";

export function vmText(zh: string, en: string): string {
  return /^zh\b/i.test(getLocale() || document.documentElement.lang || navigator.language)
    ? zh
    : en;
}
