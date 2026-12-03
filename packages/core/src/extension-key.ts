/**
 * The key under which the seller declares the accountability extension in PaymentRequired.extensions, and under which an agent
 * echoes it in PaymentPayload.extensions. It lives alone so that the resolver and the advertisement can both use it without
 * importing each other.
 */
export const ACCOUNTABILITY_EXTENSION_KEY = 'allegedly-autonomous';
