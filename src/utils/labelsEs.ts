import type { MasteryStatus } from '../types/vocab';

const CATEGORY_LABELS_ES: Record<string, string> = {
  All: 'Todas las categorías',
  Kitchen: 'Cocina',
  Food: 'Comida',
  'Home & Furniture': 'Hogar y muebles',
  Electronics: 'Electrónica',
  Accessories: 'Accesorios',
  Transport: 'Transporte',
  Outdoors: 'Exterior',
  Animals: 'Animales',
  Sports: 'Deportes',
  People: 'Personas',
  'Personal Care': 'Cuidado personal',
  Custom: 'Personalizada',
};

export function getCategoryLabelEs(category: string): string {
  return CATEGORY_LABELS_ES[category] ?? category;
}

export const MASTERY_LABELS_ES: Record<MasteryStatus, string> = {
  new: 'Nueva',
  learning: 'Aprendiendo',
  review: 'Repaso',
  mastered: 'Dominada',
};
