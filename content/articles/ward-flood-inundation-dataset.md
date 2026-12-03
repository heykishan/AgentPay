---
slug: ward-flood-inundation-dataset
title: Chennai ward-level flood inundation dataset, 2015-2024
author: Arjun Subramanian
date: 2026-11-25
tags: floods, dataset, wards, inundation, Sentinel-1
kind: dataset
summary: A ward- and locality-level record of how often, how deeply and for how long 241 Chennai mapping units flooded across 11 city-scale rain events from 2015 to 2024.
---
This dataset records how often, how deeply and for how long neighbourhoods across Chennai flooded during 11 city-scale rain events between 2015 and 2024, including the floods of November and December 2015, the heavy spells of November 2021 and Cyclone Michaung in December 2023. It covers the 200 wards of Greater Chennai Corporation plus 41 locality units in neighbouring urban local bodies and panchayats, so that fast-growing, flood-prone suburbs such as Tambaram, Mudichur and Perumbakkam are included. That makes 241 mapping units in all.

Inundation extents come from Sentinel-1 radar imagery, which sees through cloud, cross-checked against optical imagery, our field surveys of high-water marks and geotagged public reports. Depths are surveyed where possible and otherwise estimated from extents and a terrain model. This is a premium release: it is licensed for non-commercial research, teaching and journalism with attribution to Chennai Geo Lab, while commercial use, including insurance pricing and property risk scoring, requires a separate licence.

## Schema

| Column | Type | Description |
|---|---|---|
| unit_id | string | Lab-assigned identifier for the mapping unit |
| unit_type | string | `ward` for Greater Chennai Corporation wards, `locality` for units outside the corporation |
| locality | string | Principal neighbourhood name used for the unit |
| drainage_basin | string | Primary basin: Adyar, Cooum, Kosasthalaiyar, Kovalam or Buckingham Canal (north) |
| area_km2 | float | Unit area in square kilometres |
| events_flooded | integer | Number of the 11 catalogued events in which more than 10 percent of the unit was inundated |
| max_depth_m | float | Greatest inundation depth recorded in the unit across all events, in metres |
| max_depth_year | integer | Year of the event that produced max_depth_m |
| median_days_waterlogged | float | Median duration of standing water across the events that flooded the unit, in days |
| max_flooded_area_pct | float | Largest share of the unit inundated in any single event |
| depth_source | string | `survey`, `model` or `mixed` |
| confidence | string | Data-quality grade: `high`, `medium` or `low` |

## Sample records

The rows below are a subset of columns for 15 units. Where a locality spans several wards, the sample shows the most flood-affected unit.

| locality | drainage_basin | events_flooded | max_depth_m | max_depth_year | median_days_waterlogged |
|---|---|---|---|---|---|
| Velachery | Kovalam | 9 | 1.6 | 2023 | 6 |
| Pallikaranai | Kovalam | 8 | 1.4 | 2023 | 9 |
| Perumbakkam | Kovalam | 7 | 1.2 | 2023 | 8 |
| Semmenchery | Kovalam | 8 | 1.5 | 2015 | 7 |
| Mudichur | Adyar | 9 | 2.1 | 2015 | 7 |
| Varadarajapuram | Adyar | 10 | 2.3 | 2015 | 8 |
| West Tambaram | Adyar | 5 | 1.0 | 2015 | 3 |
| Manapakkam | Adyar | 6 | 1.9 | 2015 | 4 |
| Saidapet | Adyar | 5 | 2.4 | 2015 | 3 |
| Kotturpuram | Adyar | 4 | 2.6 | 2015 | 3 |
| Jafferkhanpet | Adyar | 5 | 2.0 | 2015 | 3 |
| Ashok Nagar | Adyar | 4 | 0.9 | 2015 | 2 |
| KK Nagar | Adyar | 5 | 1.1 | 2015 | 2 |
| Washermanpet | Buckingham Canal (north) | 6 | 0.7 | 2023 | 2 |
| Manali New Town | Kosasthalaiyar | 7 | 1.5 | 2023 | 6 |

Two patterns stand out. Units along the Adyar recorded their deepest water in 2015, when the river overflowed, while units in the Kovalam basin around Pallikaranai marsh recorded theirs in 2023 and stay wet the longest.

## Method notes

- Events were selected by a city-wide rainfall threshold and confirmed by satellite or field evidence of widespread inundation.
- Radar coverage of Chennai was sparse in 2015, so that year relies more heavily on optical imagery and field surveys and carries lower confidence grades.
- Waterlogging duration combines successive radar passes with field logs and resident surveys, and is rounded to whole days.
- Depths are point maxima within each unit, not unit-wide averages.

## Licence and access

The full dataset is distributed as CSV and GeoPackage files with unit boundaries. Users must cite Chennai Geo Lab and the release year, and must not redistribute the full table. All values reflect the lab's own mapping and are not official government flood records.
