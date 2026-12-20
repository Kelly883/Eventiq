import { useMemo } from 'react';

/**
 * Password strength scoring consistent with PasswordStrengthMeter:
 * level 0 empty, 1 weak, 2 medium (6+ chars, 2+ types),
 * 3 strong (8+ chars, 3+ types). score is level/3 as a percentage.
 */
export const usePasswordStrength = (password = '') =>
  useMemo(() => {
    if (!password) return { strength: 'empty', level: 0, score: 0 };
    const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((re) =>
      re.test(password),
    ).length;
    let level = 1;
    if (password.length >= 8 && variety >= 3) level = 3;
    else if (password.length >= 6 && variety >= 2) level = 2;
    const strength = level === 3 ? 'strong' : level === 2 ? 'medium' : 'weak';
    return { strength, level, score: Math.round((level / 3) * 100) };
  }, [password]);

export default usePasswordStrength;
