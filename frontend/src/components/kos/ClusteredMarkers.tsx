import {
  createElementObject,
  createPathComponent,
  extendContext,
} from '@react-leaflet/core';
import type { LayerProps } from '@react-leaflet/core';
import type { ReactNode } from 'react';

import { L } from './markerCluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';

const CLUSTER_ICON_SIZE: [number, number] = [76, 28];
const CLUSTER_ICON_ANCHOR: [number, number] = [38, 14];
const MAX_CLUSTER_RADIUS_PX = 56;
const DISABLE_CLUSTERING_ZOOM = 15;

interface ClusteredMarkersProps extends LayerProps {
  children?: ReactNode;
}

const createClusterIcon = (cluster: L.MarkerCluster): L.DivIcon => {
  const count = cluster.getChildCount();
  const label = `${count} kos di area ini, perbesar peta`;
  const html = [
    '<div class="kobo-price-pin map-cluster" role="button"',
    ` aria-label="${label}" title="${label}">${count} kos</div>`,
  ].join('');

  return L.divIcon({
    className: 'kobo-price-marker-wrapper',
    html,
    iconSize: CLUSTER_ICON_SIZE,
    iconAnchor: CLUSTER_ICON_ANCHOR,
  });
};

export const ClusteredMarkers = createPathComponent<L.MarkerClusterGroup, ClusteredMarkersProps>(
  function createClusteredMarkers({ children: _children, ...options }, context) {
    const group = L.markerClusterGroup({
      ...options,
      maxClusterRadius: MAX_CLUSTER_RADIUS_PX,
      disableClusteringAtZoom: DISABLE_CLUSTERING_ZOOM,
      showCoverageOnHover: false,
      spiderfyOnMaxZoom: true,
      zoomToBoundsOnClick: true,
      chunkedLoading: true,
      iconCreateFunction: createClusterIcon,
    });
    return createElementObject(group, extendContext(context, { layerContainer: group }));
  },
);
