from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, and_
from sqlalchemy.exc import IntegrityError
from app.models.attendance import (
    AttendanceRecord, AttendanceEvent, AttendanceCorrection, QRToken,
    DayClassification, EventType, CorrectionStatus,
)
from app.models.settings import BusinessSetting
from app.schemas.attendance import (
    CheckInRequest, CheckOutRequest, CorrectionRequest, CorrectionReviewRequest,
)
from app.utils.geo import is_within_geofence
from app.exceptions import NotFoundError, BusinessRuleError, ConflictError, ForbiddenError
from datetime import datetime, timezone, timedelta
import uuid
import math

IST_TZ = timezone(timedelta(hours=5, minutes=30))


def ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def to_business_tz(dt: datetime) -> datetime:
    return ensure_utc(dt).astimezone(IST_TZ)


class AttendanceService:
    def __init__(
        self,
        db: AsyncSession,
        shift_start_hour: int = 9,
        grace_minutes: int = 10,
        shift_end_hour: int = 19,
        full_day_threshold: float = 10.0,
        half_day_threshold: float = 5.0,
    ):
        self.db = db
        self.shift_start_hour = shift_start_hour
        self.grace_minutes = grace_minutes
        self.shift_end_hour = shift_end_hour
        self.full_day_threshold = full_day_threshold
        self.half_day_threshold = half_day_threshold

    async def _get_geofence_config(self) -> tuple[float, float, float] | None:
        res = await self.db.execute(
            select(BusinessSetting).where(
                BusinessSetting.key.in_(["shop_latitude", "shop_longitude", "geofence_radius_m", "latitude", "longitude", "geofenceRadiusM"])
            )
        )
        rows = {row.key: row.value for row in res.scalars().all()}
        lat_raw = rows.get("shop_latitude") or rows.get("latitude")
        lng_raw = rows.get("shop_longitude") or rows.get("longitude")
        rad_raw = rows.get("geofence_radius_m") or rows.get("geofenceRadiusM")
        if lat_raw is not None and lng_raw is not None:
            try:
                return float(lat_raw), float(lng_raw), float(rad_raw or 50.0)
            except (TypeError, ValueError):
                return None
        return None

    async def get_today_status(self, employee_id: uuid.UUID) -> dict:
        today = datetime.now(IST_TZ).date().isoformat()
        result = await self.db.execute(
            select(AttendanceRecord).where(
                and_(
                    AttendanceRecord.employee_id == employee_id,
                    AttendanceRecord.date == today,
                )
            )
        )
        record = result.scalars().first()

        if not record:
            return {
                "has_checked_in": False,
                "has_checked_out": False,
                "is_on_break": False,
                "record": None,
                "current_work_duration_minutes": 0.0,
            }

        is_on_break = (
            record.break_start_time is not None
            and record.break_end_time is None
        )
        has_checked_out = record.check_out_time is not None

        work_minutes = 0.0
        if record.check_in_time and not has_checked_out:
            ci_utc = ensure_utc(record.check_in_time)
            elapsed = datetime.now(timezone.utc) - ci_utc
            work_minutes = elapsed.total_seconds() / 60.0
            if record.break_duration_minutes:
                work_minutes -= record.break_duration_minutes

        return {
            "has_checked_in": True,
            "has_checked_out": has_checked_out,
            "is_on_break": is_on_break,
            "record": record,
            "current_work_duration_minutes": round(max(0.0, work_minutes), 1),
        }

    async def check_in(
        self, employee_id: uuid.UUID, data: CheckInRequest
    ) -> AttendanceRecord:
        now = datetime.now(timezone.utc)
        now_local = now.astimezone(IST_TZ)
        today = now_local.date().isoformat()

        # Check if already checked in today
        existing = await self.db.execute(
            select(AttendanceRecord).where(
                and_(
                    AttendanceRecord.employee_id == employee_id,
                    AttendanceRecord.date == today,
                )
            )
        )
        if existing.scalars().first():
            raise BusinessRuleError("Already checked in today")

        # Idempotency check
        if data.idempotency_key:
            dup = await self.db.execute(
                select(AttendanceEvent).where(
                    AttendanceEvent.idempotency_key == data.idempotency_key
                )
            )
            if dup.scalars().first():
                raise ConflictError("Duplicate check-in request")

        # Require GPS or QR verification
        has_gps = data.latitude is not None and data.longitude is not None
        has_qr = bool(data.qr_token and data.qr_token.strip())
        if not has_gps and not has_qr:
            raise BusinessRuleError("GPS coordinates or a valid QR token are required to check in")

        verification_mode = "GPS" if has_gps else "QR"
        qr_verified = False

        if has_qr:
            qr_res = await self.db.execute(
                select(QRToken).where(QRToken.nonce == data.qr_token.strip())
            )
            qr_row = qr_res.scalars().first()
            if qr_row:
                if qr_row.is_used:
                    raise BusinessRuleError("QR token has already been used")
                if ensure_utc(qr_row.expires_at) < now:
                    raise BusinessRuleError("QR token has expired")
                qr_row.is_used = True
                qr_row.used_by_employee_id = employee_id
                qr_verified = True
                verification_mode = "QR"
            elif not has_gps:
                raise BusinessRuleError("Invalid or unknown QR token")

        geofence_cfg = await self._get_geofence_config()
        if geofence_cfg and not qr_verified:
            if not has_gps:
                raise BusinessRuleError("GPS coordinates or a valid QR token are required")
            fence_lat, fence_lon, radius_m = geofence_cfg
            within, dist_m = is_within_geofence(
                data.latitude, data.longitude, fence_lat, fence_lon, radius_m
            )
            if not within:
                raise BusinessRuleError(
                    f"Outside shop geofence ({dist_m}m away, max {radius_m}m allowed)"
                )

        # Determine if late based on local shift start & grace minutes
        is_late = now_local.hour > self.shift_start_hour or (
            now_local.hour == self.shift_start_hour and now_local.minute > self.grace_minutes
        )

        record = AttendanceRecord(
            employee_id=employee_id,
            date=today,
            check_in_time=now,
            check_in_latitude=data.latitude,
            check_in_longitude=data.longitude,
            check_in_accuracy=data.accuracy,
            qr_token_used=data.qr_token,
            verification_mode=verification_mode,
            is_late=is_late,
            is_early_checkout=False,
            day_classification=DayClassification.PARTIAL_DAY.value,
        )
        self.db.add(record)
        await self.db.flush()

        event = AttendanceEvent(
            record_id=record.id,
            event_type=EventType.CHECK_IN.value,
            timestamp=now,
            latitude=data.latitude,
            longitude=data.longitude,
            accuracy=data.accuracy,
            qr_token=data.qr_token,
            idempotency_key=data.idempotency_key,
        )
        try:
            self.db.add(event)
            await self.db.flush()
        except IntegrityError:
            await self.db.rollback()
            raise ConflictError("Duplicate attendance event key")

        return record

    async def check_out(
        self, employee_id: uuid.UUID, data: CheckOutRequest
    ) -> AttendanceRecord:
        now = datetime.now(timezone.utc)
        today = now.astimezone(IST_TZ).date().isoformat()

        if data.idempotency_key:
            dup = await self.db.execute(
                select(AttendanceEvent).where(
                    AttendanceEvent.idempotency_key == data.idempotency_key
                )
            )
            if dup.scalars().first():
                raise ConflictError("Duplicate check-out request")

        result = await self.db.execute(
            select(AttendanceRecord).where(
                and_(
                    AttendanceRecord.employee_id == employee_id,
                    AttendanceRecord.date == today,
                )
            )
        )
        record = result.scalars().first()
        if not record:
            raise BusinessRuleError("Not checked in today")
        if record.check_out_time:
            raise BusinessRuleError("Already checked out")

        if record.break_start_time and not record.break_end_time:
            record.break_end_time = now
            bs_utc = ensure_utc(record.break_start_time)
            break_dur = max(0.0, (now - bs_utc).total_seconds() / 60.0)
            record.break_duration_minutes = (
                record.break_duration_minutes or 0.0
            ) + break_dur

        record.check_out_time = now
        self._compute_work_hours(record)

        event = AttendanceEvent(
            record_id=record.id,
            event_type=EventType.CHECK_OUT.value,
            timestamp=now,
            latitude=data.latitude,
            longitude=data.longitude,
            idempotency_key=data.idempotency_key,
        )
        try:
            self.db.add(event)
            await self.db.flush()
        except IntegrityError:
            await self.db.rollback()
            raise ConflictError("Duplicate attendance event key")

        return record

    async def start_break(self, employee_id: uuid.UUID) -> None:
        now = datetime.now(timezone.utc)
        today = now.astimezone(IST_TZ).date().isoformat()

        result = await self.db.execute(
            select(AttendanceRecord).where(
                and_(
                    AttendanceRecord.employee_id == employee_id,
                    AttendanceRecord.date == today,
                )
            )
        )
        record = result.scalars().first()
        if not record or record.check_out_time:
            raise BusinessRuleError("Not in active shift")
        if record.break_start_time and not record.break_end_time:
            raise BusinessRuleError("Already on break")

        record.break_start_time = now
        record.break_end_time = None

        event = AttendanceEvent(
            record_id=record.id,
            event_type=EventType.BREAK_START.value,
            timestamp=now,
        )
        self.db.add(event)
        await self.db.flush()

    async def end_break(self, employee_id: uuid.UUID) -> None:
        now = datetime.now(timezone.utc)
        today = now.astimezone(IST_TZ).date().isoformat()

        result = await self.db.execute(
            select(AttendanceRecord).where(
                and_(
                    AttendanceRecord.employee_id == employee_id,
                    AttendanceRecord.date == today,
                )
            )
        )
        record = result.scalars().first()
        if not record or not record.break_start_time or record.break_end_time:
            raise BusinessRuleError("Not currently on break")

        record.break_end_time = now
        bs_utc = ensure_utc(record.break_start_time)
        break_dur = max(0.0, (now - bs_utc).total_seconds() / 60.0)
        record.break_duration_minutes = (
            record.break_duration_minutes or 0.0
        ) + break_dur

        event = AttendanceEvent(
            record_id=record.id,
            event_type=EventType.BREAK_END.value,
            timestamp=now,
        )
        self.db.add(event)
        await self.db.flush()

    def _compute_work_hours(self, record: AttendanceRecord) -> None:
        """Calculate work hours, overtime, and day classification in local business time."""
        if not record.check_in_time or not record.check_out_time:
            return

        ci_utc = ensure_utc(record.check_in_time)
        co_utc = ensure_utc(record.check_out_time)
        total_seconds = (co_utc - ci_utc).total_seconds()
        break_seconds = (record.break_duration_minutes or 0.0) * 60.0
        worked_seconds = max(0.0, total_seconds - break_seconds)
        worked_hours = worked_seconds / 3600.0

        record.work_hours = round(worked_hours, 2)

        if worked_hours >= self.full_day_threshold:
            record.day_classification = DayClassification.FULL_DAY.value
        elif worked_hours >= self.half_day_threshold:
            record.day_classification = DayClassification.HALF_DAY.value
        elif worked_hours >= 0.5:
            record.day_classification = DayClassification.PARTIAL_DAY.value
        else:
            record.day_classification = DayClassification.ABSENT.value

        raw_overtime = max(0.0, worked_hours - self.full_day_threshold)
        overtime = 0.0
        if raw_overtime > 0:
            overtime = math.floor(raw_overtime * 2) / 2
            overtime = min(overtime, 4.0)
        record.overtime_hours = round(overtime, 2)

        co_local = co_utc.astimezone(IST_TZ)
        if co_local.hour < self.shift_end_hour - 1 or (
            co_local.hour == self.shift_end_hour - 1
            and co_local.minute < 50
        ):
            record.is_early_checkout = worked_hours < self.full_day_threshold
        else:
            record.is_early_checkout = False

    async def recompute_record(self, record_id: uuid.UUID) -> AttendanceRecord:
        result = await self.db.execute(
            select(AttendanceRecord).where(AttendanceRecord.id == record_id)
        )
        record = result.scalars().first()
        if not record:
            raise NotFoundError("AttendanceRecord", str(record_id))
        self._compute_work_hours(record)
        await self.db.flush()
        return record

    async def list_records(
        self,
        employee_id: uuid.UUID | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        skip: int = 0,
        limit: int = 50,
    ) -> dict:
        query = select(AttendanceRecord)
        count_query = select(func.count(AttendanceRecord.id))

        filters = []
        if employee_id:
            filters.append(AttendanceRecord.employee_id == employee_id)
        if date_from:
            try:
                norm_from = datetime.strptime(date_from.strip(), "%Y-%m-%d").date().isoformat()
                filters.append(AttendanceRecord.date >= norm_from)
            except (ValueError, AttributeError):
                filters.append(AttendanceRecord.date >= date_from)
        if date_to:
            try:
                norm_to = datetime.strptime(date_to.strip(), "%Y-%m-%d").date().isoformat()
                filters.append(AttendanceRecord.date <= norm_to)
            except (ValueError, AttributeError):
                filters.append(AttendanceRecord.date <= date_to)

        if filters:
            query = query.where(and_(*filters))
            count_query = count_query.where(and_(*filters))

        total = (await self.db.execute(count_query)).scalar() or 0
        result = await self.db.execute(
            query.order_by(AttendanceRecord.date.desc()).offset(skip).limit(limit)
        )
        records = result.scalars().all()
        return {"records": records, "total": total}

    async def submit_correction(
        self, employee_id: uuid.UUID, data: CorrectionRequest
    ) -> AttendanceCorrection:
        rec_res = await self.db.execute(
            select(AttendanceRecord).where(AttendanceRecord.id == data.record_id)
        )
        record = rec_res.scalars().first()
        if not record:
            raise NotFoundError("AttendanceRecord", str(data.record_id))
        if str(record.employee_id) != str(employee_id):
            raise ForbiddenError("You can only submit corrections for your own attendance records")

        if data.requested_check_in and data.requested_check_out:
            if ensure_utc(data.requested_check_out) <= ensure_utc(data.requested_check_in):
                raise BusinessRuleError("requested_check_out must be after requested_check_in")

        correction = AttendanceCorrection(
            record_id=data.record_id,
            employee_id=employee_id,
            reason=data.reason,
            requested_check_in=data.requested_check_in,
            requested_check_out=data.requested_check_out,
            status=CorrectionStatus.PENDING.value,
        )
        self.db.add(correction)
        await self.db.flush()
        return correction

    async def review_correction(
        self,
        correction_id: uuid.UUID,
        reviewer_id: uuid.UUID,
        data: CorrectionReviewRequest,
    ) -> None:
        if data.status not in (CorrectionStatus.APPROVED.value, CorrectionStatus.REJECTED.value):
            raise BusinessRuleError(f"Invalid correction review status: {data.status}")

        result = await self.db.execute(
            select(AttendanceCorrection).where(
                AttendanceCorrection.id == correction_id
            )
        )
        correction = result.scalars().first()
        if not correction:
            raise NotFoundError("Correction", str(correction_id))
        if correction.status != CorrectionStatus.PENDING.value:
            raise BusinessRuleError("Only pending corrections can be reviewed")

        correction.status = data.status
        correction.reviewed_by = reviewer_id
        correction.review_note = data.review_note

        if data.status == CorrectionStatus.APPROVED.value:
            rec_result = await self.db.execute(
                select(AttendanceRecord).where(
                    AttendanceRecord.id == correction.record_id
                )
            )
            record = rec_result.scalars().first()
            if record:
                if correction.requested_check_in:
                    record.check_in_time = correction.requested_check_in
                if correction.requested_check_out:
                    record.check_out_time = correction.requested_check_out
                self._compute_work_hours(record)

        await self.db.flush()
