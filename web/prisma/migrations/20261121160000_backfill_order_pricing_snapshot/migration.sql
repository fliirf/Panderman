UPDATE "Order" AS o
SET
  "deliveryFeeAtOrder" = COALESCE(
    (SELECT z."fee" FROM "DeliveryZone" AS z WHERE z."id" = o."deliveryZoneId"),
    0
  ),
  "extraDayRateAtOrder" = COALESCE(
    (SELECT s."extraDayRate" FROM "Settings" AS s WHERE s."id" = 'main'),
    250000
  ),
  "dpPercentAtOrder" = COALESCE(
    (SELECT s."dpPercent" FROM "Settings" AS s WHERE s."id" = 'main'),
    50
  )
WHERE o."deliveryFeeAtOrder" IS NULL
   OR o."extraDayRateAtOrder" IS NULL
   OR o."dpPercentAtOrder" IS NULL;
