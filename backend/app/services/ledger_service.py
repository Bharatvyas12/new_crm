from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, and_
from app.models.employee import Employee
from app.models.ledger import LedgerEntry, EmployeeAdvance, AdvanceRepayment, AdvanceStatus, LedgerEntryType
from app.schemas.ledger import AdvanceRequest, RepaymentCreate
from app.exceptions import NotFoundError, BusinessRuleError
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
import uuid


def _to_money(val: float | int | Decimal) -> Decimal:
    return Decimal(str(val)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


class LedgerService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def _get_running_balance(self, employee_id: uuid.UUID) -> Decimal:
        result = await self.db.execute(
            select(LedgerEntry.running_balance)
            .where(LedgerEntry.employee_id == employee_id)
            .order_by(LedgerEntry.created_at.desc())
            .limit(1)
        )
        balance = result.scalar()
        return _to_money(balance) if balance is not None else Decimal("0.00")

    async def _create_ledger_entry(
        self,
        employee_id: uuid.UUID,
        entry_type: str,
        amount: float | Decimal,
        description: str,
        created_by: uuid.UUID,
        reference_id: uuid.UUID | None = None,
        reference_type: str | None = None,
    ) -> LedgerEntry:
        running_balance = await self._get_running_balance(employee_id)
        dec_amount = _to_money(amount)

        if entry_type in [LedgerEntryType.ADVANCE_DEBIT.value, LedgerEntryType.DEDUCTION.value]:
            running_balance -= dec_amount
        else:
            running_balance += dec_amount

        entry = LedgerEntry(
            employee_id=employee_id,
            entry_type=entry_type,
            amount=float(dec_amount),
            running_balance=float(_to_money(running_balance)),
            description=description,
            reference_id=reference_id,
            reference_type=reference_type,
            created_by=created_by,
        )
        self.db.add(entry)
        await self.db.flush()
        return entry

    async def request_advance(
        self, employee_id: uuid.UUID, data: AdvanceRequest
    ) -> EmployeeAdvance:
        MAX_SINGLE_ADVANCE = Decimal("50000.00")
        MAX_TOTAL_OUTSTANDING = Decimal("100000.00")
        dec_amount = _to_money(data.amount)

        if dec_amount <= Decimal("0.00"):
            raise BusinessRuleError("Advance amount must be greater than zero")
        if dec_amount > MAX_SINGLE_ADVANCE:
            raise BusinessRuleError(
                f"Requested advance exceeds single advance policy limit of ₹{MAX_SINGLE_ADVANCE:,.0f}"
            )

        # Serialize per-employee advance requests using FOR UPDATE on Employee (if present) and active advance rows
        await self.db.execute(
            select(Employee.id).where(Employee.id == employee_id).with_for_update()
        )
        adv_rows_res = await self.db.execute(
            select(EmployeeAdvance.outstanding)
            .where(
                and_(
                    EmployeeAdvance.employee_id == employee_id,
                    EmployeeAdvance.status.in_([
                        AdvanceStatus.PENDING.value,
                        AdvanceStatus.APPROVED.value,
                        AdvanceStatus.DISBURSED.value,
                    ]),
                )
            )
            .with_for_update()
        )
        current_outstanding = sum((_to_money(v or 0) for v in adv_rows_res.scalars().all()), Decimal("0.00"))
        if current_outstanding + dec_amount > MAX_TOTAL_OUTSTANDING:
            raise BusinessRuleError(
                f"Total advances would exceed policy limit of ₹{MAX_TOTAL_OUTSTANDING:,.0f} (Current outstanding: ₹{current_outstanding:,.0f})"
            )

        advance = EmployeeAdvance(
            employee_id=employee_id,
            amount=float(dec_amount),
            outstanding=float(dec_amount),
            reason=data.reason,
            repayment_mode=data.repayment_mode,
            status=AdvanceStatus.PENDING.value,
        )
        self.db.add(advance)
        await self.db.flush()
        return advance

    async def review_advance(
        self, advance_id: uuid.UUID, reviewer_id: uuid.UUID, status: str
    ) -> None:
        result = await self.db.execute(
            select(EmployeeAdvance).where(EmployeeAdvance.id == advance_id)
        )
        advance = result.scalars().first()
        if not advance:
            raise NotFoundError("Advance", str(advance_id))
        if advance.status != AdvanceStatus.PENDING.value:
            raise BusinessRuleError("Only pending advances can be reviewed")

        if status == "APPROVED":
            advance.status = AdvanceStatus.APPROVED.value
            advance.approved_by = reviewer_id
            advance.approved_at = datetime.now(timezone.utc)
        elif status == "REJECTED":
            advance.status = AdvanceStatus.REJECTED.value
        else:
            raise BusinessRuleError(f"Invalid status: {status}")

        await self.db.flush()

    async def disburse_advance(
        self, advance_id: uuid.UUID, user_id: uuid.UUID
    ) -> None:
        result = await self.db.execute(
            select(EmployeeAdvance).where(EmployeeAdvance.id == advance_id)
        )
        advance = result.scalars().first()
        if not advance:
            raise NotFoundError("Advance", str(advance_id))
        if advance.status != AdvanceStatus.APPROVED.value:
            raise BusinessRuleError("Only approved advances can be disbursed")

        advance.status = AdvanceStatus.DISBURSED.value
        advance.disbursed_at = datetime.now(timezone.utc)

        # Create ledger entry (debit — employee owes money)
        await self._create_ledger_entry(
            employee_id=advance.employee_id,
            entry_type=LedgerEntryType.ADVANCE_DEBIT.value,
            amount=float(advance.amount),
            description=f"Advance disbursed: {advance.reason or 'N/A'}",
            created_by=user_id,
            reference_id=advance.id,
            reference_type="advance",
        )
        await self.db.flush()

    async def record_repayment(
        self, data: RepaymentCreate, user_id: uuid.UUID
    ) -> AdvanceRepayment:
        result = await self.db.execute(
            select(EmployeeAdvance).where(EmployeeAdvance.id == data.advance_id)
        )
        advance = result.scalars().first()
        if not advance:
            raise NotFoundError("Advance", str(data.advance_id))
        if advance.status != AdvanceStatus.DISBURSED.value:
            raise BusinessRuleError("Advance is not in disbursed state")
        dec_repay = _to_money(data.amount)
        dec_outstanding = _to_money(advance.outstanding)
        if dec_repay > dec_outstanding:
            raise BusinessRuleError(
                f"Repayment amount exceeds outstanding: {advance.outstanding}"
            )

        repayment = AdvanceRepayment(
            advance_id=data.advance_id,
            amount=float(dec_repay),
            mode=data.mode,
            reference_note=data.reference_note,
        )
        self.db.add(repayment)

        remaining = _to_money(dec_outstanding - dec_repay)
        advance.outstanding = float(remaining)
        if remaining <= Decimal("0.00"):
            advance.status = AdvanceStatus.REPAID.value

        await self._create_ledger_entry(
            employee_id=advance.employee_id,
            entry_type=LedgerEntryType.ADVANCE_REPAYMENT.value,
            amount=dec_repay,
            description=f"Advance repayment ({data.mode})",
            created_by=user_id,
            reference_id=advance.id,
            reference_type="advance_repayment",
        )
        await self.db.flush()
        return repayment

    async def list_advances(
        self,
        employee_id: uuid.UUID | None = None,
        status: str | None = None,
    ) -> list[EmployeeAdvance]:
        query = select(EmployeeAdvance)
        if employee_id:
            query = query.where(EmployeeAdvance.employee_id == employee_id)
        if status:
            query = query.where(EmployeeAdvance.status == status)
        result = await self.db.execute(
            query.order_by(EmployeeAdvance.created_at.desc())
        )
        return result.scalars().all()

    async def get_employee_ledger(
        self,
        employee_id: uuid.UUID | None = None,
        skip: int = 0,
        limit: int = 50,
        date_from: str | None = None,
        date_to: str | None = None,
    ) -> dict:
        query = select(LedgerEntry)
        count_query = select(func.count(LedgerEntry.id))

        filters = []
        if employee_id:
            filters.append(LedgerEntry.employee_id == employee_id)
        if date_from:
            try:
                parsed_from = datetime.strptime(date_from.strip(), "%Y-%m-%d")
                filters.append(LedgerEntry.created_at >= parsed_from)
            except (ValueError, AttributeError):
                pass
        if date_to:
            try:
                parsed_to = datetime.strptime(date_to.strip(), "%Y-%m-%d")
                filters.append(LedgerEntry.created_at <= parsed_to)
            except (ValueError, AttributeError):
                pass

        if filters:
            query = query.where(and_(*filters))
            count_query = count_query.where(and_(*filters))

        total = (await self.db.execute(count_query)).scalar() or 0
        result = await self.db.execute(
            query.order_by(LedgerEntry.created_at.desc()).offset(skip).limit(limit)
        )
        entries = result.scalars().all()
        return {"entries": entries, "total": total}

    async def export_ledger_csv(
        self,
        employee_id: uuid.UUID | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
    ) -> str:
        data = await self.get_employee_ledger(
            employee_id=employee_id, skip=0, limit=1000, date_from=date_from, date_to=date_to
        )
        entries = data.get("entries", [])

        import io
        import csv
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["Entry ID", "Employee ID", "Type", "Amount", "Running Balance", "Description", "Created At"])

        for e in entries:
            writer.writerow([
                str(e.id),
                str(e.employee_id),
                e.entry_type,
                f"{float(e.amount):.2f}",
                f"{float(e.running_balance):.2f}",
                e.description or "",
                e.created_at.isoformat() if e.created_at else "",
            ])
        return output.getvalue()