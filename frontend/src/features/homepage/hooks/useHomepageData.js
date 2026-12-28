import { useQuery } from '@tanstack/react-query';
import { api } from '../../../lib/api';

// One bundled request for the whole homepage (trending + upcoming +
// categories). Previously each section fired its own API call (4-5 in
// parallel); on the free Render backend each Laravel bootstrap costs
// ~2s and they serialise, so first paint waited on the slowest.
// Falls back to the legacy per-section calls if the bundle endpoint
// is not deployed yet (frontend/backend deploy skew).
const fetchHomepageBundle = async () => {
  try {
    const res = await api.get('/homepage');
    const data = res.data?.data || {};
    return {
      trending: data.trending || [],
      upcoming: data.upcoming || [],
      categories: data.categories || [],
    };
  } catch {
    const [trendingRes, upcomingRes, categoriesRes] = await Promise.all([
      api.get('/events?sort=trending&limit=3'),
      api.get('/events?sort=upcoming&limit=10'),
      api.get('/categories'),
    ]);
    const rows = (r) => r.data?.data || r.data || [];
    return {
      trending: rows(trendingRes),
      upcoming: rows(upcomingRes),
      categories: rows(categoriesRes),
    };
  }
};

const bundleQuery = {
  queryKey: ['homepage-bundle'],
  queryFn: fetchHomepageBundle,
  staleTime: 5 * 60 * 1000,
};

export const useHomepageData = () => {
  const q = useQuery(bundleQuery);
  return {
    ...q,
    data: q.data
      ? { events: q.data.upcoming, categories: q.data.categories }
      : undefined,
  };
};

export const useTrendingEvents = () => {
  const q = useQuery(bundleQuery);
  return { ...q, data: q.data?.trending };
};

export const useUpcomingEvents = () => {
  const q = useQuery(bundleQuery);
  return { ...q, data: q.data?.upcoming };
};

export const useCategories = () => {
  const q = useQuery(bundleQuery);
  return { ...q, data: q.data?.categories };
};
