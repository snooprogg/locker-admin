import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, ValidatorFn, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ApiCallsService } from '../../../../services/apicalls.service';
import { CompartmentRow, CompartmentShape, Option } from '../../../../models/site';
import { Toast } from '../../../../components/toast/toast';
import { FunctionsService } from '../../../../services/functions.service';

const SCHEMA = 'lockers';

export const COMPARTMENT_SHAPES: Option<CompartmentShape>[] = [
  { value: 'cylindrical', label: 'Cylindrical' },
  { value: 'rectangular', label: 'Rectangular' },
];

/** Required only while the sibling `shape` control has the given value. */
function requiredForShape(shape: CompartmentShape): ValidatorFn {
  return (c: AbstractControl) =>
    c.parent?.get('shape')?.value === shape ? Validators.required(c) : null;
}

@Component({
  selector: 'app-add-compartment_size',
  imports: [ReactiveFormsModule, RouterLink, Toast],
  templateUrl: './add.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
})
export class AddCompartmentSize implements OnInit {
  private fb    = inject(NonNullableFormBuilder);
  private api   = inject(ApiCallsService);
  private route = inject(ActivatedRoute);
  private fs    = inject(FunctionsService);

  readonly shapes = COMPARTMENT_SHAPES;

  /** Set when editing an existing compartment (route `lockers/sizes/edit/:id`). */
  compartmentSizeId = signal<string | null>(null);
  isEdit = computed(() => this.compartmentSizeId() !== null);
  loadingCompartment = signal(false);
  /** Snapshot of the loaded compartment's form values so Discard can revert to them. */
  private loadedValue: ReturnType<AddCompartmentSize['form']['getRawValue']> | null = null;

  saving  = signal(false);
  error   = signal<string | null>(null);
  success = signal<string | null>(null);

  form = this.fb.group({
    label:    ['', [Validators.required, Validators.maxLength(120)]],
    shape:    this.fb.control<CompartmentShape | ''>('', Validators.required),
    width:    this.fb.control<number | null>(null, [requiredForShape('rectangular'), Validators.min(0.01)]),
    height:   this.fb.control<number | null>(null, [requiredForShape('rectangular'), Validators.min(0.01)]),
    diameter: this.fb.control<number | null>(null, [requiredForShape('cylindrical'), Validators.min(0.01)]),
    depth:    this.fb.control<number | null>(null, [Validators.required, Validators.min(0.01)]),
  });

  /** Mirrors the shape control so the template can show only the relevant dimensions. */
  shape = signal<CompartmentShape | ''>('');

  constructor() {
    this.f.shape.valueChanges.pipe(takeUntilDestroyed()).subscribe((shape) => {
      this.shape.set(shape);
      for (const c of [this.f.width, this.f.height, this.f.diameter]) c.updateValueAndValidity();
    });
  }

  get f() {
    return this.form.controls;
  }

  ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      this.compartmentSizeId.set(id);
      this.loadCompartment(id);
    }
  }

  invalid(name: keyof typeof this.form.controls) {
    const c = this.form.controls[name];
    return c.invalid && (c.touched || c.dirty);
  }

  onDiscard() {
    this.error.set(null);
    this.success.set(null);
    this.loadedValue ? this.form.reset(this.loadedValue) : this.form.reset();
  }

  private async loadCompartment(id: string) {
    this.fs.show();
    this.loadingCompartment.set(true);
    this.form.disable();
    try {
      const [c] = (await firstValueFrom(
        this.api.apiCall(`rest/v1/compartment_sizes?id=eq.${id}&select=*`, 'GET', null, true, { schema: SCHEMA }),
      )) as CompartmentRow[];
      if (!c) throw new Error('Compartment not found.');
      this.form.patchValue({
        label:    c.label,
        shape:    c.shape,
        width:    c.width,
        height:   c.height,
        diameter: c.diameter,
        depth:    c.depth,
      });
      this.loadedValue = this.form.getRawValue();
    } catch (err) {
      this.error.set(this.describeError(err));
    } finally {
      this.fs.hide();
      this.loadingCompartment.set(false);
      this.form.enable();
    }
  }

  async onSubmit() {
    this.error.set(null);
    this.success.set(null);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.fs.show();
    this.saving.set(true);
    this.form.disable();

    try {
      const compartment = await this.saveCompartment();
      if (this.isEdit()) {
        this.success.set(`"${compartment.label}" updated.`);
        this.loadedValue = this.form.getRawValue();
      } else {
        this.success.set(`"${compartment.label}" saved.`);
        this.form.reset();
      }
    } catch (err) {
      this.error.set(this.describeError(err));
    } finally {
      this.fs.hide();
      this.saving.set(false);
      this.form.enable();
    }
  }

  /** POST a new compartment, or PATCH the one being edited. */
  private async saveCompartment(): Promise<CompartmentRow> {
    const v = this.form.getRawValue();
    const rectangular = v.shape === 'rectangular';
    // Dimensions that don't apply to the chosen shape are stored as null
    const row = {
      label:       v.label.trim(),
      shape:       v.shape,
      width:    rectangular ? v.width : null,
      height:   rectangular ? v.height : null,
      diameter: rectangular ? null : v.diameter,
      depth:    v.depth,
    };
    const id = this.compartmentSizeId();
    const [compartment] = await firstValueFrom(
      this.api.apiCall(id ? `rest/v1/compartment_sizes?id=eq.${id}` : 'rest/v1/compartment_sizes', id ? 'PATCH' : 'POST', row, true, {
        schema: SCHEMA,
        headers: { Prefer: 'return=representation' },
      }),
    );
    if (!compartment) throw new Error('Compartment not found.');
    return compartment as CompartmentRow;
  }

  private describeError(err: unknown): string {
    const e = err as { error?: { code?: string; message?: string }; message?: string; status?: number };
    if (e?.status === 401 || e?.status === 403) return 'You are not authorized to manage compartments. Please sign in again.';
    if (e?.error?.code === '23505') return 'A compartment with that label already exists.';
    return e?.error?.message ?? e?.message ?? 'Something went wrong while saving the compartment.';
  }
}
