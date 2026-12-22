import type { Theme } from './theme';

interface MapRule {
  featureType?: string;
  elementType?: string;
  stylers: Record<string, string>[];
}

const color = (value: string) => [{ color: value }];
const hidden = [{ visibility: 'off' }];

/**
 * Google Maps style from the three map tokens, so blue stays free for "you". Shops and
 * transit are hidden. Google's logo and attribution must stay visible.
 */
export function mapStyle({ colors }: Theme): MapRule[] {
  return [
    { elementType: 'geometry', stylers: color(colors.mapBlock) },
    { elementType: 'labels.icon', stylers: hidden },
    { elementType: 'labels.text.fill', stylers: color(colors.text) },
    { elementType: 'labels.text.stroke', stylers: color(colors.mapRoad) },
    { featureType: 'road', elementType: 'geometry', stylers: color(colors.mapRoad) },
    { featureType: 'water', elementType: 'geometry', stylers: color(colors.mapNature) },
    { featureType: 'landscape.natural', elementType: 'geometry', stylers: color(colors.mapNature) },
    { featureType: 'poi', stylers: hidden },
    {
      featureType: 'poi.park',
      elementType: 'geometry',
      stylers: [{ visibility: 'on' }, ...color(colors.mapNature)],
    },
    { featureType: 'transit', stylers: hidden },
  ];
}
