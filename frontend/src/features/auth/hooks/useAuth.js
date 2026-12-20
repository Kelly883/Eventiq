import { useAuthContext } from '../context/AuthContext.jsx';

/**
 * Canonical auth hook (PRD step 1 structure). Thin alias over
 * useAuthContext so feature code imports from hooks/ while AuthContext
 * remains the single source of auth state.
 */
export const useAuth = () => useAuthContext();

export default useAuth;
