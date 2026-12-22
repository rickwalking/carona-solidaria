const BRAZILIAN = /^\+55(\d{2})(\d{4,5})(\d{4})$/;

/** "+5511987654321" as "(11) 98765-4321". Any other number stays as it is. */
export const formatPhone = (phone: string): string => phone.replace(BRAZILIAN, '($1) $2-$3');

/** Digit by digit for a screen reader, which would read a number of eleven digits. */
export const speakPhone = (phone: string): string =>
  [...formatPhone(phone).replace(/\D/g, '')].join(' ');
