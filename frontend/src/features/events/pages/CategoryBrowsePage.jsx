import React from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';

/**
 * Legacy category route. The canonical category address is
 * /events?category=<slug> — every in-app link (homepage sections, footer,
 * browse chips, detail category chip) uses that form, so this route only
 * exists to keep old /events/category/<slug> links working by redirecting
 * to the canonical URL, preserving any other query params.
 */
const CategoryBrowsePage = () => {
  const { categoryId } = useParams();
  const [searchParams] = useSearchParams();

  const next = new URLSearchParams(searchParams);
  if (categoryId) next.set('category', categoryId);
  const query = next.toString();

  return <Navigate to={`/events${query ? `?${query}` : ''}`} replace />;
};

export default CategoryBrowsePage;
