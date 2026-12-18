import type { FC } from 'react';

export interface SkeletonProps {
  variant?: string;
  className?: string;
  count?: number;
  width?: string | number;
  height?: string | number;
}

export declare const Skeleton: FC<SkeletonProps>;
export declare const SkeletonWithImage: FC<SkeletonProps>;
export declare const SkeletonTitle: FC<SkeletonProps>;
export declare const SkeletonText: FC<SkeletonProps>;
declare const SkeletonDefault: FC<SkeletonProps>;
export default SkeletonDefault;
