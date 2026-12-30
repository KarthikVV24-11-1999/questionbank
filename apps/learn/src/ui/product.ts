/// <reference types="vite/client" />
/** What the product is called. A setting of the build until the owner chooses a name. */
export const PRODUCT_NAME: string = (import.meta.env?.['VITE_PRODUCT_NAME'] as string | undefined) ?? 'Question Bank';
export const TAGLINE = 'Practice for JEE and NEET, with explanations for every answer';
